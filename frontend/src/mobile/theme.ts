import { createLightTheme, type BrandVariants, type Theme } from '@fluentui/react-components';

// Dark green: shade 80 is the primary button colour (about 7:1 against white, for sunlight).
const green: BrandVariants = {
  10: '#03140a', 20: '#062110', 30: '#092d17', 40: '#0c391e',
  50: '#0f4525', 60: '#11512c', 70: '#135a31', 80: '#166534',
  90: '#2a7a47', 100: '#3f8f5b', 110: '#56a370', 120: '#6fb686',
  130: '#8ac89e', 140: '#a7d9b7', 150: '#c5e8d0', 160: '#e4f5e9',
};

/** Fluent theme for the Android app: body text 20px instead of 14px. */
export const mobileTheme: Theme = {
  ...createLightTheme(green),
  fontSizeBase100: '15px',
  lineHeightBase100: '20px',
  fontSizeBase200: '17px',
  lineHeightBase200: '24px',
  fontSizeBase300: '20px',
  lineHeightBase300: '28px',
  fontSizeBase400: '22px',
  lineHeightBase400: '30px',
  fontSizeBase500: '24px',
  lineHeightBase500: '32px',
  fontSizeBase600: '28px',
  lineHeightBase600: '36px',
  fontSizeHero700: '30px',
  lineHeightHero700: '38px',
  fontSizeHero800: '32px',
  lineHeightHero800: '40px',
  fontSizeHero900: '36px',
  lineHeightHero900: '44px',
  // Darker secondary text than the web theme
  colorNeutralForeground2: '#242424',
  colorNeutralForeground3: '#424242',
};
