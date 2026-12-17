// Safari on the Mac refuses a light toolbar while the system is in dark mode:
// it swaps in its own grey instead. Light is a luminance of 0.5 or more, taken
// with the usual weights but on the encoded sRGB channels, not linear light.
// The ceiling sits a little under that so rounding cannot carry a colour over.
export const DARK_MODE_CEILING = 0.47;

export const toolbarLuminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// A colour as the toolbar should be given it: untouched in light mode, and
// dimmed to the ceiling in dark mode if it is over. Scaling all three channels
// together keeps the hue. Takes and is measured in encoded sRGB, 0 to 1.
export function toolbarTint(
  rgb,
  dark = Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches)
) {
  const luminance = toolbarLuminance(rgb);
  const scale = dark && luminance > DARK_MODE_CEILING ? DARK_MODE_CEILING / luminance : 1;

  return `rgb(${rgb.map((v) => Math.round(v * scale * 255)).join(", ")})`;
}
