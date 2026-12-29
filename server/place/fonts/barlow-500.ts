/**
 * Every character barlow-500.woff2 draws, read from the file's own cmap with fontTools, never guessed:
 * TTFont('barlow-500.woff2').getBestCmap(), printed as ranges. Made again whenever the file changes.
 */
export const BARLOW = /[ \u{21}-\u{7e}\u{a0}-\u{113}\u{116}-\u{12b}\u{12d}-\u{131}\u{133}-\u{137}\u{139}-\u{13e}\u{140}-\u{148}\u{14a}-\u{14d}\u{14f}-\u{17e}\u{18f}\u{192}\u{1a0}-\u{1a1}\u{1af}-\u{1b0}\u{1cd}-\u{1ce}\u{1d4}\u{1e5}\u{1e7}\u{1e9}\u{1ef}\u{1ff}\u{218}-\u{21b}\u{21f}\u{228}-\u{229}\u{237}\u{259}\u{292}\u{2bb}-\u{2bc}\u{2c6}-\u{2c7}\u{2c9}\u{2da}\u{2dc}-\u{2dd}\u{300}-\u{301}\u{303}-\u{304}\u{308}-\u{309}\u{323}\u{1e80}-\u{1e85}\u{1ea0}-\u{1ef9}\u{2013}-\u{2014}\u{2018}-\u{201a}\u{201c}-\u{201e}\u{2020}\u{2022}\u{2026}\u{2032}-\u{2033}\u{2039}-\u{203a}\u{2044}\u{20a3}\u{20ac}\u{20ba}\u{20bd}\u{2113}\u{2122}\u{2212}\u{2215}]/u
