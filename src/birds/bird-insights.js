// Display metadata for Bird Ear's fast lane. Mirrors BIRD_QUESTIONS in server/questions.js.

export const BIRD_CATEGORIES = [
  { id: "detect", title: "Detect", accent: "lime" },
  { id: "sound", title: "Sound", accent: "cyan" },
  { id: "scene", title: "Scene", accent: "magenta" },
];

export const FAMILY_LABELS = {
  songbird: "Songbird",
  corvid: "Crow / jay",
  dove_pigeon: "Dove / pigeon",
  woodpecker: "Woodpecker",
  owl: "Owl",
  waterbird: "Waterbird",
  raptor: "Raptor",
  parrot_exotic: "Parrot",
  poultry: "Poultry",
  no_bird: "No bird",
};

export const BIRD_INSIGHTS = [
  {
    key: "bird_present", category: "detect", type: "noul",
    title: "Bird", why: "The cascade gate: species ID only runs when this says yes",
    yes: "Bird!", no: "No bird", alertYes: true,
  },
  {
    key: "bird_family", category: "detect", type: "choice",
    title: "Family", why: "Coarse group: passed to the species model as a hint",
    labels: FAMILY_LABELS,
  },
  {
    key: "call_type", category: "sound", type: "choice",
    title: "Sound type", why: "Song vs call vs alarm",
    labels: { song: "Song", call: "Call / chip", alarm: "Alarm", chorus: "Chorus", mechanical: "Drumming", none: "None" },
  },
  {
    key: "bird_count", category: "sound", type: "choice",
    title: "How many", why: "One bird or a crowd",
    labels: { one: "One", few: "A few", many: "Many", none: "None" },
  },
  {
    key: "listening_quality", category: "scene", type: "score",
    title: "ID quality", why: "Is the recording clear enough to identify?",
    levels: ["None", "Faint", "Masked", "Clear", "Crisp"],
    gradient: "clarity",
  },
  {
    key: "backdrop", category: "scene", type: "choice",
    title: "Background", why: "What else the mic hears",
    labels: { quiet: "Quiet", wind_rain: "Wind / rain", traffic: "Traffic", people: "People", music: "Music" },
  },
];
