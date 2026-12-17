"""BirdNET sidecar for Bird Ear.

A tiny HTTP server around the `birdnet` package (BirdNET 3.0 acoustic + geo models, ONNX).
It keeps one prediction session warm so each clip takes ~100 ms instead of a cold start.

  GET  /health                 → model info
  GET  /locate?q=98101         → ZIP or "lat, lon" → coordinates + species expected this week
  POST /identify               → {audio: base64 WAV, location?: "98101" | "47.6, -122.3", week?: 1-48}
                                 → detections, best first, filtered to the species expected there

Standard library only, besides birdnet itself. Runs in Docker: see birdnet/Dockerfile.
"""

import base64
import datetime as dt
import io
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("PORT", "8790"))
MIN_CONFIDENCE = float(os.environ.get("BIRDNET_MIN_CONFIDENCE", "0.1"))
ZIP_FILE = os.environ.get("ZIP_FILE", "/app/zips.tsv")
MAX_BODY = 4_000_000  # base64 of ~15 s at 32 kHz is ~1.3 MB
MODEL_NAME = "BirdNET 3.0"


def birdnet_week(day: dt.date) -> int:
    """BirdNET's geo model uses a 48-week year: four 'weeks' per month."""
    return (day.month - 1) * 4 + min(4, (day.day - 1) // 7 + 1)


def load_zips(path: str) -> dict[str, tuple[float, float]]:
    zips = {}
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                z, lat, lon = line.rstrip("\n").split("\t")
                zips[z] = (float(lat), float(lon))
    except FileNotFoundError:
        print(f"⚠️  {path} not found: ZIP lookup disabled", flush=True)
    return zips


LATLON = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$")


def split_label(label: str) -> tuple[str, str]:
    """'Bombycilla cedrorum_Cedar Waxwing' → ('Cedar Waxwing', 'Bombycilla cedrorum')."""
    sci, _, common = label.partition("_")
    return (common or sci), sci


class Engine:
    def __init__(self):
        import birdnet  # imported here so spawned worker processes don't load models at import time

        t0 = time.time()
        self.acoustic = birdnet.load("acoustic", "3.0", "onnx")
        self.geo = birdnet.load("geo", "3.0", "onnx")
        self.sample_rate = self.acoustic.get_sample_rate()
        # One worker keeps memory low (the fp32 model is ~350 MB); it still uses every core.
        self.session = self.acoustic.predict_session(
            top_k=5, n_workers=1, batch_size=8, default_confidence_threshold=MIN_CONFIDENCE
        )
        self.session.__enter__()
        self.lock = threading.Lock()  # the session runs one analysis at a time
        self.geo_cache: dict[tuple, set[str]] = {}
        self.zips = load_zips(ZIP_FILE)
        print(f"🐦 {MODEL_NAME} ready in {time.time() - t0:.1f}s · {self.acoustic.n_species} classes · "
              f"{len(self.zips)} ZIPs · {self.sample_rate} Hz", flush=True)

    def locate(self, q: str) -> dict | None:
        q = (q or "").strip()
        if re.fullmatch(r"\d{5}", q):
            if q not in self.zips:
                return None
            lat, lon = self.zips[q]
            return {"lat": lat, "lon": lon, "source": "zip", "zip": q}
        m = LATLON.match(q)
        if m:
            lat, lon = float(m.group(1)), float(m.group(2))
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                return {"lat": lat, "lon": lon, "source": "coordinates"}
        return None

    def expected(self, lat: float, lon: float, week: int) -> set[str]:
        key = (round(lat, 1), round(lon, 1), week)
        if key not in self.geo_cache:
            self.geo_cache[key] = self.geo.predict(lat, lon, week=week).to_set()
        return self.geo_cache[key]

    def identify(self, wav: bytes, location: str = "", week: int | None = None) -> dict:
        import soundfile as sf

        audio, sr = sf.read(io.BytesIO(wav), dtype="float32", always_2d=False)
        week = week or birdnet_week(dt.date.today())
        loc = self.locate(location) if location else None
        expected = self.expected(loc["lat"], loc["lon"], week) if loc else None

        t0 = time.time()
        with self.lock:
            df = self.session.run_arrays((audio, int(sr))).to_dataframe()
        infer_ms = round((time.time() - t0) * 1000)

        # A 6 s clip is two 3 s segments: keep each species' best score and how many segments it won.
        best: dict[str, dict] = {}
        for label, conf in zip(df["species_name"], df["confidence"]):
            d = best.setdefault(label, {"label": label, "confidence": 0.0, "segments": 0})
            d["confidence"] = max(d["confidence"], float(conf))
            d["segments"] += 1
        ranked = sorted(best.values(), key=lambda d: d["confidence"], reverse=True)

        detections, out_of_range = [], []
        for d in ranked:
            common, sci = split_label(d["label"])
            item = {"species": common, "scientific_name": sci, "confidence": round(d["confidence"], 3), "segments": d["segments"]}
            (detections if expected is None or d["label"] in expected else out_of_range).append(item)

        return {
            "model": MODEL_NAME,
            "inferMs": infer_ms,
            "seconds": round(len(audio) / sr, 2),
            "sampleRate": sr,
            "week": week,
            "location": loc,
            "expectedSpecies": len(expected) if expected is not None else None,
            "detections": detections[:5],
            "outOfRange": out_of_range[:3],
        }


ENGINE: Engine | None = None


class Handler(BaseHTTPRequestHandler):
    server_version = "birdnet-sidecar/1"

    def log_message(self, fmt, *args):  # one short line per request
        print(f"{self.command} {self.path.split('?')[0]} {args[1] if len(args) > 1 else ''}", flush=True)

    def send_json(self, status: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/health":
            return self.send_json(200, {
                "ok": True,
                "model": MODEL_NAME,
                "classes": ENGINE.acoustic.n_species,
                "sampleRate": ENGINE.sample_rate,
                "zips": len(ENGINE.zips),
                "week": birdnet_week(dt.date.today()),
            })
        if url.path == "/locate":
            q = parse_qs(url.query).get("q", [""])[0]
            loc = ENGINE.locate(q)
            if not loc:
                return self.send_json(404, {"error": "unknown_location"})
            week = birdnet_week(dt.date.today())
            return self.send_json(200, {**loc, "week": week, "expectedSpecies": len(ENGINE.expected(loc["lat"], loc["lon"], week))})
        self.send_json(404, {"error": "not_found"})

    def do_POST(self):
        if urlparse(self.path).path != "/identify":
            return self.send_json(404, {"error": "not_found"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self.send_json(413 if length > MAX_BODY else 400, {"error": "invalid_body"})
        try:
            body = json.loads(self.rfile.read(length))
            wav = base64.b64decode(body["audio"], validate=True)
            week = body.get("week")
            if week is not None and not (isinstance(week, int) and 1 <= week <= 48):
                return self.send_json(400, {"error": "invalid_week"})
        except (KeyError, ValueError, TypeError):
            return self.send_json(400, {"error": "invalid_audio"})
        t0 = time.time()
        try:
            out = ENGINE.identify(wav, str(body.get("location") or "")[:80], week)
        except Exception as err:  # bad WAV, model error: report it, keep serving
            print(f"identify failed: {err!r}", flush=True)
            return self.send_json(422, {"error": "analysis_failed", "detail": str(err)[:200]})
        self.send_json(200, {**out, "latencyMs": round((time.time() - t0) * 1000)})


if __name__ == "__main__":  # required: birdnet's worker processes re-import this file
    ENGINE = Engine()
    httpd = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"listening on :{PORT}", flush=True)
    try:
        httpd.serve_forever()
    finally:
        ENGINE.session.__exit__(None, None, None)
