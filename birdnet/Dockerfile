# syntax=docker/dockerfile:1
# BirdNET sidecar for Bird Ear. Build and run it with `docker compose up -d birdnet` from the repo root.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN useradd --create-home app
WORKDIR /app

# Layers go from slowest-changing to fastest, so editing server.py rebuilds in seconds.
# 1. The library (onnxruntime, numpy, pandas…): ~300 MB.
RUN pip install birdnet==1.7.0

# 2. US ZIP code centroids (Census 2025 Gazetteer, public domain) for the location filter.
#    Done at build time so no ZIP code ever leaves the container at runtime.
RUN python - <<'PY'
import io, urllib.request, zipfile
url = "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/2025_Gaz_zcta_national.zip"
raw = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(url, timeout=60).read()))
rows = raw.read(raw.namelist()[0]).decode().splitlines()[1:]
with open("/app/zips.tsv", "w") as out:
    for r in rows:
        f = r.split("|")
        out.write(f"{f[0]}\t{f[6].strip()}\t{f[7].strip()}\n")
print(len(rows), "ZIPs")
PY

USER app
# 3. The models (~390 MB), baked in so the container starts fast and works offline.
RUN python -c "import birdnet; birdnet.load('acoustic', '3.0', 'onnx'); birdnet.load('geo', '3.0', 'onnx')" 2>&1 | tail -1

# 4. Our code.
COPY server.py .

EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=3s --start-period=60s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8790/health', timeout=2)"
CMD ["python", "server.py"]
