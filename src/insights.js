// Display metadata for each Decisions API question. Mirrors server/questions.js keys.

export const CATEGORIES = [
  { id: "speech", title: "Speech & Language", accent: "cyan" },
  { id: "speaker", title: "Speaker Profile", accent: "violet" },
  { id: "emotion", title: "Emotion & Acoustics", accent: "magenta" },
];

export const INSIGHTS = [
  {
    key: "contains_speech", category: "speech", type: "noul",
    title: "Human speech", why: "Semantic VAD",
    yes: "Speech", no: "No speech",
  },
  {
    key: "spoken_language", category: "speech", type: "choice", needsSpeech: true,
    title: "Language", why: "Route to regional model",
    labels: {
      en: "English", es: "Spanish", de: "German", fr: "French", zh: "Chinese",
      ja: "Japanese", hi: "Hindi", ar: "Arabic", pt: "Portuguese", other: "Other",
    },
    flags: { en: "EN", es: "ES", de: "DE", fr: "FR", zh: "ZH", ja: "JA", hi: "HI", ar: "AR", pt: "PT", other: "··" },
  },
  {
    key: "vocal_profile", category: "speaker", type: "choice", needsSpeech: true,
    title: "Vocal profile", why: "Persona routing",
    labels: { masculine: "Masculine", feminine: "Feminine", child_voice: "Child" },
  },
  {
    key: "speaker_count", category: "speaker", type: "choice", needsSpeech: true,
    title: "Speakers", why: "Cross-talk detection",
    labels: { single_speaker: "Solo", two_speakers_clean: "Turn-taking", overlapping_crosstalk: "Crosstalk" },
    alert: ["overlapping_crosstalk"],
  },
  {
    key: "caller_sentiment", category: "emotion", type: "score", needsSpeech: true,
    title: "Sentiment", why: "Live escalation trigger",
    levels: ["Calm", "Neutral", "Impatient", "Angry", "Screaming"],
    gradient: "sentiment",
  },
  {
    key: "audio_clarity", category: "emotion", type: "score",
    title: "Clarity", why: "\u201cCan you repeat that?\u201d",
    levels: ["Unintelligible", "Poor", "Fair", "Good", "Studio"],
    gradient: "clarity",
  },
  {
    key: "acoustic_event", category: "emotion", type: "choice",
    title: "Acoustic event", why: "Smart-home & security triage",
    labels: {
      normal_speech: "Speech", cough_sneeze: "Cough / sneeze", laughter: "Laughter", crying: "Crying",
      siren: "Siren", dog_bark: "Dog bark", glass_break: "Glass break", other: "Ambient",
    },
    alert: ["siren", "glass_break", "crying"],
  },
];

export const UNCERTAIN_BELOW = 0.55;
