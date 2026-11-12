// The 7 Audio X-Ray questions sent with every live chunk.
// The model never sees the keys, so every `instructions` is a full sentence.

export const QUESTIONS = {
  // ── Speech & Language ────────────────────────────────────────────────
  contains_speech: {
    type: "noul",
    instructions: "Does this audio clip contain human speech?",
    criteria: {
      true_description: "A human is audibly speaking words, even briefly or quietly.",
      false_description: "Only noise, music, silence, or non-speech sounds.",
    },
  },
  spoken_language: {
    type: "choice",
    instructions: "Which language is being spoken in this audio clip?",
    criteria: {
      en: "English",
      es: "Spanish",
      de: "German",
      fr: "French",
      zh: "Chinese (Mandarin or Cantonese)",
      ja: "Japanese",
      hi: "Hindi",
      ar: "Arabic",
      pt: "Portuguese",
      other: "Another language, or no intelligible speech.",
    },
  },

  // ── Speaker Profile ──────────────────────────────────────────────────
  vocal_profile: {
    type: "choice",
    instructions: "Which description best matches the voice of the main speaker?",
    criteria: {
      masculine: "An adult voice that sounds masculine.",
      feminine: "An adult voice that sounds feminine.",
      child_voice: "The voice of a child.",
    },
  },
  speaker_count: {
    type: "choice",
    instructions: "How many people are speaking in this clip, and do they overlap?",
    criteria: {
      single_speaker: "Only one person speaks.",
      two_speakers_clean: "Two or more people take turns without talking over each other.",
      overlapping_crosstalk: "Multiple people talk over each other at the same time.",
    },
  },

  // ── Emotion & Acoustics ──────────────────────────────────────────────
  caller_sentiment: {
    type: "score",
    instructions: "How agitated does the speaker sound?",
    criteria: [
      "Calm: relaxed, soft, unhurried.",
      "Neutral: ordinary conversational tone.",
      "Impatient: clipped, hurried, mildly annoyed.",
      "Angry: raised voice, clearly upset.",
      "Screaming: yelling or shouting at full volume.",
    ],
  },
  audio_clarity: {
    type: "score",
    instructions: "How clear and intelligible is the recording quality of this audio?",
    criteria: [
      "Unintelligible: overwhelmed by wind, static, or distortion.",
      "Poor: heavy noise, words hard to make out.",
      "Fair: some background noise but mostly understandable.",
      "Good: clear with minor noise.",
      "Studio-grade: crisp, close-mic, no noise.",
    ],
  },
  acoustic_event: {
    type: "choice",
    instructions: "What is the most prominent sound event in this clip?",
    criteria: {
      normal_speech: "Ordinary talking.",
      cough_sneeze: "A cough or sneeze.",
      laughter: "Laughing.",
      crying: "Crying or sobbing.",
      siren: "An emergency siren.",
      dog_bark: "A dog barking.",
      glass_break: "Glass breaking or shattering.",
      other: "Silence, music, or another sound not listed.",
    },
  },
};
