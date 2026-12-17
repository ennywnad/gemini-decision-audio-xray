import { CATEGORIES, INSIGHTS, UNCERTAIN_BELOW } from "../insights.js";

const pct = (p) => `${Math.round(p * 100)}`;

/** Builds one dense grid of compact chips (category = accent color). */
export function mountCards(root, { insights = INSIGHTS, categories = CATEGORIES } = {}) {
  const accentOf = Object.fromEntries(categories.map((c) => [c.id, c.accent]));
  const cards = new Map();

  for (const ins of insights) {
    const card = document.createElement("article");
    card.className = `card card-${ins.type} accent-${accentOf[ins.category]} is-empty`;
    card.id = `card-${ins.key}`;
    card.title = ins.why;
    card.innerHTML = `
      <header class="card-head">
        <h3 class="card-title">${ins.title}</h3>
        <span class="card-conf mono" aria-label="confidence">--</span>
      </header>
      <div class="card-value" aria-live="polite"><span class="value-text">—</span></div>
      <div class="card-viz">${vizMarkup(ins)}</div>
    `;
    root.append(card);
    cards.set(ins.key, { card, ins });
  }

  return {
    update(answers) {
      const speechP = answers?.contains_speech?.noul ?? 1;
      for (const [key, { card, ins }] of cards) {
        const a = answers?.[key];
        if (a) renderCard(card, ins, a, speechP);
      }
    },
    reset() {
      for (const { card } of cards.values()) {
        card.classList.add("is-empty");
        card.classList.remove("is-uncertain", "is-muted", "is-alert", "is-yes", "is-no");
        card.querySelector(".value-text").textContent = "—";
        card.querySelector(".card-conf").textContent = "--";
        const sub = card.querySelector(".viz-sub");
        if (sub) sub.textContent = "";
      }
    },
  };
}

function vizMarkup(ins) {
  if (ins.type === "score") {
    const ticks = ins.levels.map(() => "<i></i>").join("");
    return `<div class="track track-${ins.gradient}"><div class="ticks">${ticks}</div><div class="marker"></div></div>`;
  }
  // noul + choice: a thin bar for the shown answer's probability, plus a tiny sub-line.
  return `<div class="meter"><div class="meter-fill"></div></div><div class="viz-sub mono"></div>`;
}

function setValue(card, text) {
  const v = card.querySelector(".value-text");
  if (v.textContent !== text) {
    v.textContent = text;
    v.classList.remove("flip");
    void v.offsetWidth; // restart animation
    v.classList.add("flip");
  }
}

function renderCard(card, ins, a, speechP) {
  card.classList.remove("is-empty");
  const conf = a.confidence ?? 0;
  card.querySelector(".card-conf").textContent = `${pct(conf)}%`;
  card.classList.toggle("is-uncertain", conf < UNCERTAIN_BELOW);
  card.classList.toggle("is-muted", Boolean(ins.needsSpeech) && speechP < 0.5);

  let alert = false;

  if (ins.type === "noul") {
    const p = a.noul ?? 0.5;
    const yes = p >= 0.5;
    setValue(card, yes ? ins.yes : ins.no);
    card.classList.toggle("is-yes", yes);
    card.classList.toggle("is-no", !yes);
    alert = Boolean((ins.alertYes && yes) || (ins.alertNo && !yes));
    card.querySelector(".meter-fill").style.setProperty("--p", p);
    card.querySelector(".viz-sub").textContent = `P(yes) ${p.toFixed(2)}`;
  } else if (ins.type === "choice") {
    setValue(card, ins.labels[a.choice] ?? a.choice ?? "—");
    alert = Boolean(ins.alert?.includes(a.choice));
    const sorted = Object.entries(a.probabilities ?? {}).sort((x, y) => y[1] - x[1]);
    const [, topP = 0] = sorted[0] ?? [];
    const [runnerKey, runnerP] = sorted[1] ?? [];
    card.querySelector(".meter-fill").style.setProperty("--p", topP);
    card.querySelector(".viz-sub").textContent = runnerKey
      ? `2nd ${ins.labels[runnerKey] ?? runnerKey} ${pct(runnerP)}%`
      : "";
  } else if (ins.type === "score") {
    const probs = a.probabilities ?? {};
    const level = Object.keys(probs).reduce((best, k) => (probs[k] > (probs[best] ?? -1) ? k : best), "0");
    setValue(card, ins.levels[Number(level)] ?? "—");
    const max = ins.levels.length - 1;
    const norm = Math.min(1, Math.max(0, (a.score ?? 0) / max));
    card.querySelector(".marker").style.setProperty("--x", norm);
    if (ins.key === "caller_sentiment") alert = (a.score ?? 0) >= 2.5;
    if (ins.key === "audio_clarity") alert = (a.score ?? 4) <= 1;
  }

  card.classList.toggle("is-alert", alert && conf >= UNCERTAIN_BELOW);
  card.classList.remove("pulse");
  void card.offsetWidth;
  card.classList.add("pulse");
}
