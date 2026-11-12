// Semantic-to-Fluid mapping configuration for the Gemini Decisions API ASCII Art page.
// Maps the 5 core audio dimensions (Tone, Speakers, Topic, Music, Speaking vs. Singing)
// to physical fluid parameters, vivid high-contrast color palettes, attractor topologies, and glyph ramps.

export const TONE_PROFILES = {
  warm_joyful: {
    label: "Warm & Joyful",
    tagline: "Buoyant solar convection & rising ember eddies",
    buoyancy: -0.45, // upward thermal lift (negative Y is up)
    vorticity: 1.45,
    dissipation: 0.965,
    curlFreq: 2.5,
    curlSpeed: 1.25,
    darkPalette: [
      [140, 45, 18],   // warm terracotta base (clearly visible on dark bg)
      [235, 94, 20],   // vibrant solar orange
      [255, 170, 0],   // golden amber
      [255, 243, 176], // luminous sunlit cream peak
    ],
    lightPalette: [
      [215, 145, 95],
      [217, 72, 15],
      [180, 32, 12],
      [95, 12, 4],
    ],
  },
  calm_serene: {
    label: "Calm & Serene",
    tagline: "Laminar bioluminescent tide & long silky trails",
    buoyancy: -0.06,
    vorticity: 0.75,
    dissipation: 0.98,
    curlFreq: 1.6,
    curlSpeed: 0.65,
    darkPalette: [
      [22, 88, 128],   // visible deep ocean teal
      [0, 168, 218],   // bioluminescent cyan
      [72, 228, 240],  // bright aqua
      [218, 252, 255], // seafoam white peak
    ],
    lightPalette: [
      [110, 168, 195],
      [18, 110, 148],
      [8, 68, 102],
      [4, 32, 54],
    ],
  },
  analytical_focused: {
    label: "Analytical & Focused",
    tagline: "Quantized phosphor streamlines & crisp vector lattice",
    buoyancy: 0.0,
    vorticity: 1.05,
    dissipation: 0.96,
    curlFreq: 3.0,
    curlSpeed: 0.95,
    darkPalette: [
      [16, 105, 84],   // terminal phosphor green base
      [0, 196, 154],   // emerald matrix
      [0, 245, 212],   // electric mint cyan
      [224, 255, 248], // crisp white-cyan peak
    ],
    lightPalette: [
      [115, 150, 205],
      [25, 88, 192],
      [12, 62, 165],
      [6, 24, 78],
    ],
  },
  tense_urgent: {
    label: "Tense & Urgent",
    tagline: "High-vorticity turbulent shear & electric vermilion shockwaves",
    buoyancy: -0.22,
    vorticity: 2.3,
    dissipation: 0.945,
    curlFreq: 4.0,
    curlSpeed: 1.85,
    darkPalette: [
      [148, 22, 38],   // crimson base
      [235, 38, 42],   // high-voltage red
      [255, 115, 20],  // flare orange
      [255, 238, 130], // white-hot yellow peak
    ],
    lightPalette: [
      [205, 110, 105],
      [198, 32, 32],
      [148, 14, 14],
      [68, 4, 4],
    ],
  },
  melancholic_somber: {
    label: "Melancholic & Somber",
    tagline: "Downward indigo rain drift & slow twilight diffusion",
    buoyancy: 0.38, // downward rain drift
    vorticity: 0.85,
    dissipation: 0.978,
    curlFreq: 1.85,
    curlSpeed: 0.7,
    darkPalette: [
      [62, 54, 148],   // rich visible twilight indigo (never invisible black!)
      [99, 102, 241],  // luminous periwinkle violet
      [165, 180, 252], // soft lavender mist
      [238, 242, 255], // starlight silver peak
    ],
    lightPalette: [
      [135, 128, 192],
      [82, 66, 164],
      [48, 34, 120],
      [22, 14, 64],
    ],
  },
  dramatic_expressive: {
    label: "Dramatic & Expressive",
    tagline: "Sweeping theatrical vortices & iridescent magenta-gold flares",
    buoyancy: -0.25,
    vorticity: 1.95,
    dissipation: 0.968,
    curlFreq: 2.8,
    curlSpeed: 1.45,
    darkPalette: [
      [128, 24, 118],  // deep royal magenta
      [218, 30, 146],  // neon rose
      [255, 92, 138],  // vibrant coral pink
      [255, 224, 130], // theatrical gold peak
    ],
    lightPalette: [
      [188, 118, 174],
      [162, 24, 118],
      [114, 12, 86],
      [52, 4, 42],
    ],
  },
};

export const AROUSAL_LEVELS = ["Tranquil", "Gentle", "Conversational", "Animated", "Explosive"];

export const SPEAKER_TOPOLOGIES = {
  none: {
    label: "Ambient Field",
    short: "0 Voices",
    count: 0,
    orbitSpeed: 0.3,
    radiusFactor: 0.0,
    coupling: 0.0,
    description: "Unbounded ambient curl-fluid drift field",
  },
  one_speaker: {
    label: "Solo Singularity",
    short: "1 Speaker",
    count: 1,
    orbitSpeed: 0.45,
    radiusFactor: 0.04,
    coupling: 0.5,
    description: "Central harmonic core radiating concentric cymatic currents",
  },
  two_speakers: {
    label: "Binary Dipole",
    short: "2 Speakers",
    count: 2,
    orbitSpeed: 0.65,
    radiusFactor: 0.25,
    coupling: 1.0,
    description: "Two counter-rotating poles exchanging dialogue streams",
  },
  small_group: {
    label: "Triad Constellation",
    short: "3–4 Speakers",
    count: 3,
    orbitSpeed: 0.8,
    radiusFactor: 0.28,
    coupling: 1.25,
    description: "Polygonal vortex nodes weaving multi-voice currents",
  },
  overlapping_crowd: {
    label: "Crosstalk Lattice",
    short: "Crowd / Choir",
    count: 6,
    orbitSpeed: 1.2,
    radiusFactor: 0.33,
    coupling: 1.65,
    description: "Multi-emitter turbulent interference across the grid",
  },
};

export const TOPIC_LEXICONS = {
  technology_science: {
    label: "Tech & Science",
    badge: "λ // 01",
    ramp: " ·.:;/\\<>[]{}01∆∑λΩ#█",
    tokens: ["0101", "λ=>", "∑(x)", "∆t", "//AI", "<fn>", "{0x}", "π≈3", "[OK]"],
    gridQuantize: 0.7,
  },
  nature_cosmos: {
    label: "Nature & Cosmos",
    badge: "✦ ≈ ❀",
    ramp: " ·.~≈≋°*+✦❀❁❂☼☽★✶✺▓█",
    tokens: ["✦⋆✦", "☼", "☽⋆", "≈≈≈", "❀❁", "★", "∞", "≋~≋", "✺"],
    gridQuantize: 0.0,
  },
  art_music_culture: {
    label: "Art, Music & Culture",
    badge: "♪ ◈ ✦",
    ramp: " ·∙•○◎◇◆◈♪♫♬✦❖░▒▓█",
    tokens: ["♪♫", "♫♬", "◈◆◈", "✦", "◎", "❖", "♩♪", "◇"],
    gridQuantize: 0.15,
  },
  love_human_connection: {
    label: "Human Connection",
    badge: "♡ ∞ ✧",
    ramp: " ·.｡°∘♡✧✦❀∞≈⋈♥❤▒▓█",
    tokens: ["♡", "♥‿♥", "∞", "✧♡✧", "⋈", "✦", "∘♡∘"],
    gridQuantize: 0.0,
  },
  business_society: {
    label: "Work & Society",
    badge: "§ ≡ ▣",
    ramp: " ·.-+=≡#§¤%&@▣▤▥▦▧▨█",
    tokens: ["§", "≡≡", "¤", "+%", "##", "↗↗", "▣▤", "±"],
    gridQuantize: 0.55,
  },
  adventure_play: {
    label: "Play & Adventure",
    badge: "⚡ ★ ▲",
    ramp: " ·.~^»*+xX⚡★◈▲▼◀▶▒▓█",
    tokens: ["⚡", "★彡", "▲▼", "▶▶", "✦", "»»", "◈"],
    gridQuantize: 0.25,
  },
  abstract_unintelligible: {
    label: "Pure Typographic Field",
    badge: ".:*#@",
    ramp: " .,·:;!i1tfLCG08@#░▒▓█",
    tokens: [":::", "///", "···", "===", "###", "@@@"],
    gridQuantize: 0.1,
  },
};

export const VOCAL_MODES = {
  speaking: {
    label: "Speaking",
    tagline: "Staccato syllabic bursts & directional flow vectors",
    ribbonStrength: 0.15,
    packetBurst: 1.1,
    persistence: 0.955,
    directionalGlyphs: true,
  },
  singing: {
    label: "Singing",
    tagline: "Sustained legato harmonic aurora ribbons",
    ribbonStrength: 1.0,
    packetBurst: 0.3,
    persistence: 0.985,
    directionalGlyphs: false,
  },
  rhythmic_rap_chant: {
    label: "Rhythmic / Rap / Chant",
    tagline: "Quantized kinetic shockwaves & cadence locks",
    ribbonStrength: 0.35,
    packetBurst: 1.5,
    persistence: 0.945,
    directionalGlyphs: true,
  },
  humming_vocalizing: {
    label: "Humming / Vocalizing",
    tagline: "Concentric breath halos & soft standing ripples",
    ribbonStrength: 0.82,
    packetBurst: 0.25,
    persistence: 0.98,
    directionalGlyphs: false,
  },
  no_vocals: {
    label: "Instrumental / No Vocals",
    tagline: "Pure acoustic field without vocal articulation",
    ribbonStrength: 0.35,
    packetBurst: 0.2,
    persistence: 0.968,
    directionalGlyphs: false,
  },
};

export const DEFAULT_DECISION_STATE = {
  vocal_tone: "calm_serene",
  tone_arousal: 1.6,
  speaker_count: "one_speaker",
  spoken_topic: "abstract_unintelligible",
  is_music: 0.12,
  vocal_mode: "speaking",
};
