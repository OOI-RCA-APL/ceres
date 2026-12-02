/** The console's zoom, the factor a CSS pixel is drawn at.

The root element carries the zoom as the `zoom` property, so pointer coordinates and
`getBoundingClientRect` report drawn pixels while lengths set in styles, `offsetWidth` and
`clientWidth` stay in CSS pixels. Code that measures one and sets the other converts through
`cssPixels` or `drawnPixels`.
*/
export function consoleZoom(): number {
  if (typeof document === 'undefined') {
    return 1
  }

  const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom)
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1
}

/** `drawn`, a length in drawn pixels such as a pointer travel, in CSS pixels. */
export function cssPixels(drawn: number): number {
  return drawn / consoleZoom()
}

/** `css`, a length in CSS pixels such as an `offsetWidth`, in drawn pixels. */
export function drawnPixels(css: number): number {
  return css * consoleZoom()
}
