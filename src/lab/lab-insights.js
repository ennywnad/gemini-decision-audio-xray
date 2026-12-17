// Display metadata for the Lab's fast-lane questions. Mirrors LAB_QUESTIONS in server/questions.js.

export const LAB_CATEGORIES = [
  { id: "voice", title: "Voice", accent: "cyan" },
  { id: "sound", title: "Sound", accent: "lime" },
  { id: "music", title: "Music", accent: "violet" },
  { id: "feel", title: "Feel", accent: "magenta" },
];

export const SOURCE_LABELS = {
  live_voice: "Live voice",
  recorded_music: "Music",
  bird: "Bird",
  pet_animal: "Pet / animal",
  household: "Household",
  traffic_outdoor: "Outdoors",
  quiet_room: "Quiet",
};

export const WHO_LABELS = {
  adult_feminine: "Adult (fem.)",
  adult_masculine: "Adult (masc.)",
  child: "Child",
  mixed_group: "Group",
  none: "Nobody",
};

export const MODE_LABELS = {
  speaking: "Speaking",
  singing: "Singing",
  humming_whistling: "Humming",
  rap_chant: "Rap / chant",
  none: "No voice",
};

export const LAB_INSIGHTS = [
  {
    key: "vocal_mode", category: "voice", type: "choice",
    title: "Voice is…", why: "Speaking vs singing: switches on the pitch coach",
    labels: MODE_LABELS,
  },
  {
    key: "who_is_vocalizing", category: "voice", type: "choice",
    title: "Who", why: "Voice type: adult or child (not identity)",
    labels: WHO_LABELS,
  },
  {
    key: "contains_speech", category: "voice", type: "noul",
    title: "Words", why: "Cascade gate: wake up the transcription lane",
    yes: "Words heard", no: "No words",
  },
  {
    key: "sound_source", category: "sound", type: "choice",
    title: "Main source", why: "What the room sounds like right now",
    labels: SOURCE_LABELS,
  },
  {
    key: "music_mode", category: "music", type: "choice",
    title: "Major / minor", why: "Cross-checked against the edge key detector",
    labels: { major: "Major", minor: "Minor", no_melody: "No melody" },
  },
  {
    key: "music_style", category: "music", type: "choice",
    title: "Style", why: "Genre guess",
    labels: {
      pop: "Pop", rock: "Rock", hiphop_rnb: "Hip-hop / R&B", classical_choral: "Classical",
      folk_acoustic: "Folk", childrens_song: "Kids' song", electronic: "Electronic", none: "None",
    },
  },
  {
    key: "singing_steadiness", category: "music", type: "score",
    title: "Pitch steadiness", why: "The model's ear. Compare with the measured in-tune %",
    levels: ["n/a", "Wobbly", "Okay", "Solid", "Excellent"],
    gradient: "clarity",
  },
  {
    key: "beat_speed", category: "music", type: "score",
    title: "Beat speed", why: "The model's sense of tempo. Compare with the measured BPM",
    levels: ["No beat", "Slow", "Moderate", "Upbeat", "Fast"],
    gradient: "sentiment",
  },
  {
    key: "vocal_mood", category: "feel", type: "choice",
    title: "Mood", why: "Emotional tone",
    labels: { joyful: "Joyful", calm: "Calm", focused: "Focused", tense: "Tense", sad: "Sad" },
  },
  {
    key: "energy", category: "feel", type: "score",
    title: "Energy", why: "Intensity",
    levels: ["Still", "Soft", "Moderate", "Lively", "Intense"],
    gradient: "sentiment",
  },
];
