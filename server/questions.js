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



// ── Audio X-Ray Lab (/lab) ─────────────────────────────────────────────────
// The "fast lane": 9 questions answered in ONE Decisions call every second.
// Several of these also act as a cheap gate for the slower generative "listen" lane.
export const LAB_QUESTIONS = {
  contains_speech: {
    type: "noul",
    instructions: "Does this audio clip contain human speech or sung words?",
    criteria: {
      true_description: "A human is audibly speaking or singing words, even briefly or quietly.",
      false_description: "Only noise, instrumental music, animal sounds, silence, or wordless sounds.",
    },
  },
  vocal_mode: {
    type: "choice",
    instructions: "How is the main human voice in this clip being used?",
    criteria: {
      speaking: "Ordinary spoken speech or conversation.",
      singing: "Melodic singing with sustained, pitched notes.",
      humming_whistling: "Humming, whistling, or wordless melodic vocalizing.",
      rap_chant: "Rhythmic rapping, chanting, or cadenced spoken word.",
      none: "No human voice is present.",
    },
  },
  who_is_vocalizing: {
    type: "choice",
    instructions: "Whose voice is most prominent in this clip?",
    criteria: {
      adult_feminine: "An adult voice that sounds feminine.",
      adult_masculine: "An adult voice that sounds masculine.",
      child: "The voice of a child.",
      mixed_group: "Two or more people of clearly different voice types together.",
      none: "No human voice is present.",
    },
  },
  sound_source: {
    type: "choice",
    instructions: "What is the main source of sound in this clip?",
    criteria: {
      live_voice: "A person speaking, singing, or vocalizing live in the room.",
      recorded_music: "Recorded or played music: a song, instruments, or a beat.",
      bird: "A bird singing, chirping, or calling.",
      pet_animal: "A dog, cat, or other non-bird animal.",
      household: "Household or kitchen sounds: dishes, appliances, doors, water running.",
      traffic_outdoor: "Traffic, vehicles, wind, rain, or other outdoor ambience.",
      quiet_room: "Near-silence or quiet room tone with no clear source.",
    },
  },
  music_mode: {
    type: "choice",
    instructions: "If there is music or singing, does the melody sound major (bright) or minor (dark)?",
    criteria: {
      major: "Bright, happy, or resolved-sounding: a major key.",
      minor: "Dark, sad, tense, or wistful-sounding: a minor key.",
      no_melody: "No clear melody or harmony is audible.",
    },
  },
  music_style: {
    type: "choice",
    instructions: "What style of music or singing is this, if any?",
    criteria: {
      pop: "Pop or contemporary radio music.",
      rock: "Rock, punk, or guitar-driven band music.",
      hiphop_rnb: "Hip-hop, rap, R&B, or soul.",
      classical_choral: "Classical, orchestral, opera, or choral music.",
      folk_acoustic: "Folk, country, or acoustic singer-songwriter.",
      childrens_song: "A children's song, nursery rhyme, or playful sing-along.",
      electronic: "Electronic, dance, or synth-driven music.",
      none: "There is no music or singing in this clip.",
    },
  },
  vocal_mood: {
    type: "choice",
    instructions: "What is the emotional mood of the main voice or music?",
    criteria: {
      joyful: "Happy, playful, excited, or laughing.",
      calm: "Calm, gentle, relaxed, or soothing.",
      focused: "Matter-of-fact, explanatory, or concentrated.",
      tense: "Frustrated, stressed, upset, or arguing.",
      sad: "Sad, tender, tired, or wistful.",
    },
  },
  energy: {
    type: "score",
    instructions: "How energetic or intense is the sound in this clip?",
    criteria: [
      "Still: silent or barely audible.",
      "Soft: quiet and gentle.",
      "Moderate: normal everyday energy.",
      "Lively: loud, animated, or expressive.",
      "Intense: shouting, belting, or very loud.",
    ],
  },
  singing_steadiness: {
    type: "score",
    instructions: "If someone is singing or humming, how steady and in tune does their pitch sound?",
    criteria: [
      "Not applicable: nobody is singing or humming.",
      "Wobbly: pitch wanders a lot and misses notes.",
      "Okay: mostly finds the notes with some drift.",
      "Solid: steady, confident pitch with small slips.",
      "Excellent: precise, controlled, and in tune.",
    ],
  },
  beat_speed: {
    type: "score",
    instructions: "If there is a steady beat or pulse (music, clapping, tapping, a rhythmic chant), how fast is it?",
    criteria: [
      "No steady beat: speech, silence, noise, or free-time music.",
      "Slow: under about 80 beats per minute, like a ballad or lullaby.",
      "Moderate: about 80 to 110 beats per minute, a walking pace.",
      "Upbeat: about 110 to 140 beats per minute, most pop and dance.",
      "Fast: over about 140 beats per minute, running pace or faster.",
    ],
  },
};

// ── Sing coach (/coach) ────────────────────────────────────────────────────
// The pitch scoring is pure DSP in the browser. These two questions only add badges: is this real
// singing (not humming or talking), and does it sound like a child (unlocks a kid theme).
export const COACH_QUESTIONS = {
  vocal_mode: {
    type: "choice",
    instructions: "How is the main human voice in this clip being used?",
    criteria: {
      singing: "Singing with an open mouth: sustained, pitched notes or a 'laaa' sound.",
      humming_whistling: "Humming with the mouth closed, or whistling.",
      speaking: "Ordinary speech, not singing.",
      none: "No human voice is present.",
    },
  },
  who_is_vocalizing: {
    type: "choice",
    instructions: "Whose voice is most prominent in this clip?",
    criteria: {
      child: "A child's voice.",
      adult: "An adult's voice.",
      none: "No human voice.",
    },
  },
};

// ── Bird Ear (/birds) ──────────────────────────────────────────────────────
// Fast lane for the bird page. The Decisions API can't name a species from an open set,
// but it can say "is there a bird", what kind of sound it is, and a coarse family.
// The family + bird_present answers gate the slower species-ID call.
export const BIRD_QUESTIONS = {
  bird_present: {
    type: "noul",
    instructions: "Can a real, live bird be heard singing, chirping, or calling anywhere in this clip?",
    criteria: {
      true_description: "A real bird song, chirp, tweet, trill, caw, coo, or call is audible, even faintly in the background.",
      false_description: "No real bird sounds. Speech, music, or a person imitating or talking about birds does not count.",
    },
  },
  bird_family: {
    type: "choice",
    instructions: "If a bird is audible, which group of birds does it most sound like?",
    criteria: {
      songbird: "A small songbird: robin, sparrow, finch, warbler, wren, thrush, or similar melodic singer.",
      corvid: "A crow, raven, jay, or magpie: harsh caws, squawks, or rattles.",
      dove_pigeon: "A dove or pigeon: soft cooing.",
      woodpecker: "A woodpecker or flicker: drumming, pecking, or sharp calls.",
      owl: "An owl: hoots or screeches.",
      waterbird: "A duck, goose, gull, heron, or shorebird.",
      raptor: "A hawk, eagle, or falcon: high screams or whistles.",
      parrot_exotic: "A parrot, parakeet, cockatoo, or pet/exotic bird.",
      poultry: "A chicken, rooster, or turkey.",
      no_bird: "No bird is audible.",
    },
  },
  call_type: {
    type: "choice",
    instructions: "What kind of bird sound is this?",
    criteria: {
      song: "A song: a longer, patterned, musical phrase, often repeated.",
      call: "A call: short chips, chirps, or single notes.",
      alarm: "An alarm or scold: harsh, rapid, agitated notes.",
      chorus: "Many birds singing together (a dawn chorus or a flock).",
      mechanical: "Non-vocal sounds: drumming, wing beats, or pecking.",
      none: "No bird sound.",
    },
  },
  bird_count: {
    type: "choice",
    instructions: "How many different birds seem to be making sounds?",
    criteria: {
      one: "One bird.",
      few: "Two or three birds.",
      many: "Many birds or a flock.",
      none: "No birds.",
    },
  },
  backdrop: {
    type: "choice",
    instructions: "What else is in the background of this clip?",
    criteria: {
      quiet: "Mostly quiet: a calm outdoor or indoor background.",
      wind_rain: "Wind, rain, rustling leaves, or water.",
      traffic: "Traffic, engines, or machinery.",
      people: "People talking or other human activity.",
      music: "Music playing.",
    },
  },
  listening_quality: {
    type: "score",
    instructions: "How clearly can the bird sounds be heard for identification?",
    criteria: [
      "No bird sound at all.",
      "Very faint or buried in noise.",
      "Audible but partly masked.",
      "Clear.",
      "Crisp and close: excellent for identification.",
    ],
  },
};
