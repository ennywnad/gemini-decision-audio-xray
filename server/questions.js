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

// The 6 Fluid ASCII Art questions sent with every live chunk on /ascii.
// Covers: (1) Tone + intensity, (2) Amount of speakers, (3) Topics spoken about,
// (4) If it's music, and (5) Speaking vs. singing.
export const ASCII_QUESTIONS = {
  // ── 1. Tone & Emotional Intensity ────────────────────────────────────
  vocal_tone: {
    type: "choice",
    instructions: "What is the predominant emotional tone or mood of the voices or audio in this clip?",
    criteria: {
      warm_joyful: "Warm, cheerful, enthusiastic, playful, upbeat, or laughing.",
      calm_serene: "Calm, gentle, peaceful, soothing, meditative, or relaxed.",
      analytical_focused: "Measured, informative, matter-of-fact, serious, or technical.",
      tense_urgent: "Urgent, anxious, hurried, heated, frustrated, or agitated.",
      melancholic_somber: "Sad, reflective, wistful, minor-key, tender, or somber.",
      dramatic_expressive: "Theatrical, passionate, emphatic, grand, or awe-struck.",
    },
  },
  tone_arousal: {
    type: "score",
    instructions: "How energetic, intense, or forceful is the vocal delivery or sound in this clip?",
    criteria: [
      "Tranquil: whisper-quiet, still, or near-silent.",
      "Gentle: soft, unhurried, low-key energy.",
      "Conversational: balanced, natural everyday energy.",
      "Animated: lively, expressive, elevated projection and pace.",
      "Explosive: shouting, belting, roaring, or peak dramatic intensity.",
    ],
  },

  // ── 2. Amount of Speakers ────────────────────────────────────────────
  speaker_count: {
    type: "choice",
    instructions: "How many distinct human voices (speaking or singing) are audible in this clip?",
    criteria: {
      none: "No human voices at all (silence, instrumental music, or ambient noise only).",
      one_speaker: "A single solo person speaking or singing.",
      two_speakers: "Two distinct people conversing, taking turns, or singing a duet.",
      small_group: "Three or four distinct voices talking or harmonizing together.",
      overlapping_crowd: "Many overlapping voices, lively crosstalk, a crowd, or a choir.",
    },
  },

  // ── 3. Topics Being Spoken About ─────────────────────────────────────
  spoken_topic: {
    type: "choice",
    instructions: "What topic or subject matter is being spoken or sung about in this audio clip?",
    criteria: {
      technology_science: "Technology, AI, software, coding, science, math, or engineering.",
      nature_cosmos: "Nature, weather, animals, oceans, forests, space, or the physical universe.",
      art_music_culture: "Art, music, design, cinema, literature, creativity, or philosophy.",
      love_human_connection: "Love, relationships, family, friendship, emotions, or personal memories.",
      business_society: "Work, business, finance, news, politics, productivity, or daily planning.",
      adventure_play: "Games, sports, travel, food, humor, storytelling, or casual banter.",
      abstract_unintelligible: "No identifiable verbal topic (instrumental, humming, silence, or unintelligible).",
    },
  },

  // ── 4. If It's Music ─────────────────────────────────────────────────
  is_music: {
    type: "noul",
    instructions: "Does this audio clip contain music (musical instruments, beats, harmony, or a song)?",
    criteria: {
      true_description: "Musical instruments, melodies, beats, rhythmic backing, or singing in a song are audible.",
      false_description: "Purely spoken speech, ambient room noise, or silence with no musical elements.",
    },
  },

  // ── 5. Speaking vs. Singing ──────────────────────────────────────────
  vocal_mode: {
    type: "choice",
    instructions: "How are the human vocals being delivered in this audio clip: speaking or singing?",
    criteria: {
      speaking: "Natural spoken speech, conversation, or prose narration.",
      singing: "Melodic singing with sustained pitches, vocal melody, or lyrical phrases.",
      rhythmic_rap_chant: "Rhythmic flow, rapping, chanting, beatboxing, or cadenced spoken word.",
      humming_vocalizing: "Humming, whistling, la-la-la, or non-verbal melodic vocalization.",
      no_vocals: "No human vocal delivery is present in the clip.",
    },
  },
};

// The Animal Sound Imitation Game questions sent with every live chunk on /animals.
export const ANIMAL_QUESTIONS = {
  animal_sound: {
    type: "choice",
    instructions: "Which animal sound is the person imitating or vocalizing in this audio clip?",
    criteria: {
      dog: "A dog barking, woofing, arfing, growling playfully, or howling (woof, bark, ruff, awooo).",
      cat: "A cat meowing, mewing, purring, or hissing (meow, mew, purr).",
      cow: "A cow or bull mooing (moooo, lowing).",
      rooster: "A rooster crowing or chicken clucking (cock-a-doodle-doo, bawk-bawk, cluck).",
      lion: "A lion, tiger, or bear roaring or snarling fiercely (roar, grrrr, rawr).",
      sheep: "A sheep or goat bleating (baaaa, maaaa).",
      pig: "A pig oinking, grunting, or snorting (oink-oink, snort).",
      duck: "A duck or goose quacking or honking (quack-quack, honk).",
      monkey: "A monkey or chimpanzee chattering, screeching, or making ooh-ooh-aah-aah sounds.",
      owl: "An owl hooting softly or calling (hoo, hoo-hoo, twit-twoo).",
      snake: "A snake hissing with a sustained sibilant sound (ssssss).",
      frog: "A frog ribbiting or croaking (ribbit, croak).",
      none: "Silence, ordinary spoken words, background noise, or no recognizable animal sound imitation.",
    },
  },
  imitation_enthusiasm: {
    type: "score",
    instructions: "How expressive, energetic, and committed is the vocal animal imitation in this clip?",
    criteria: [
      "Silent: no vocal sound audible.",
      "Timid: very quiet, hesitant, or barely audible.",
      "Playful: clear, casual animal sound imitation.",
      "Committed: loud, expressive, and convincing animal vocalization.",
      "Wild: full theatrical commitment, dramatic and unmistakable!",
    ],
  },
};


