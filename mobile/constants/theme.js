// VibeStream Design System
export const Colors = {
  // Lemon, charcoal, and electric lavender brand palette
  primary: '#FFF21A',
  primaryLight: '#FFF86A',
  primaryDark: '#756900',
  accent: '#A66BFF',
  accentGlow: '#C49AFF',
  teal: '#00D4D4',            // Teal highlight
  tealDark: '#00A8A8',

  // Charcoal surfaces keep the bright accents focused and readable
  bg: '#171717',
  bgCard: '#1F1F1F',
  bgElevated: '#292929',
  bgInput: '#232323',
  bgModal: '#1B1B1B',
  bgGlass: 'rgba(166,107,255,0.08)',
  bgGlassStrong: 'rgba(166,107,255,0.16)',

  // Text
  textPrimary: '#F5F3F8',
  textSecondary: '#B9B4C0',
  textMuted: '#85808A',
  textInverse: '#171717',

  // Gradient stops
  gradientStart: '#171717',
  gradientMid: '#241B2D',
  gradientEnd: '#171717',
  gradientPrimary: ['#FFF21A', '#A66BFF'],
  gradientCool: ['#171717', '#1F1F1F'],
  gradientPlayer: ['#302819', '#171717', '#171717'],

  // Semantic
  success: '#22C55E',
  warning: '#F59E0B',
  error: '#EF4444',
  info: '#3B82F6',

  // Source badges
  sourcJamendo: '#00C9A7',
  sourceMusopen: '#8B5CF6',
  sourceFMA: '#F59E0B',

  // Misc
  border: '#34313A',
  borderLight: '#49444F',
  borderGlow: 'rgba(166,107,255,0.32)',
  white: '#FFFFFF',
  black: '#000000',
  transparent: 'transparent',

  // Mini player
  miniPlayerBg: 'rgba(23,23,23,0.98)',

  // Overlay
  overlay: 'rgba(0,0,0,0.85)',
  overlayLight: 'rgba(0,0,0,0.5)',
};

// Typography
export const Typography = {
  fontFamily: {
    regular: 'Poppins_400Regular',
    medium: 'Poppins_500Medium',
    semibold: 'Poppins_600SemiBold',
    bold: 'Poppins_700Bold',
  },
  fontSize: {
    xs: 10,
    sm: 12,
    base: 14,
    md: 16,
    lg: 18,
    xl: 20,
    '2xl': 24,
    '3xl': 28,
    '4xl': 32,
    '5xl': 40,
  },
  lineHeight: {
    tight: 1.2,
    normal: 1.5,
    relaxed: 1.8,
  },
};

// Spacing scale
export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  base: 16,
  lg: 20,
  xl: 24,
  '2xl': 32,
  '3xl': 40,
  '4xl': 48,
  '5xl': 64,
};

// Border radii
export const Radius = {
  sm: 6,
  md: 10,
  lg: 14,
  xl: 20,
  '2xl': 28,
  full: 999,
};

// Soft accent glows keep the charcoal surfaces from feeling flat.
export const Shadow = {
  sm: {
    shadowColor: '#A66BFF',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 6,
    elevation: 4,
  },
  md: {
    shadowColor: '#A66BFF',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.22,
    shadowRadius: 12,
    elevation: 8,
  },
  lg: {
    shadowColor: '#A66BFF',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.28,
    shadowRadius: 20,
    elevation: 16,
  },
  accent: {
    shadowColor: '#FFF21A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 8,
  },
};

export const BOTTOM_TAB_HEIGHT = 72;
export const MINI_PLAYER_HEIGHT = 76;
