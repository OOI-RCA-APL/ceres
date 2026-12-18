import { platform } from '@floating-ui/dom'
import type { Platform, Rect } from '@floating-ui/dom'

/** The zoom the CSS `zoom` property draws `element` at, 1 where the browser lacks the property. */
function currentZoom(element: Element): number {
  return (element as Element & { currentCSSZoom?: number }).currentCSSZoom ?? 1
}

/** Whether a floating element is placed against the window rather than a containing element. */
async function isPlacedOnWindow(floating: HTMLElement): Promise<boolean> {
  const offsetParent = await platform.getOffsetParent?.(floating)
  return offsetParent == null || !(offsetParent instanceof Element)
}

const { convertOffsetParentRelativeRectToViewportRelativeRect, getElementRects } = platform

/** @workaround `@floating-ui/dom` 1.8.0 `getRectRelativeToOffsetParent` and
`convertOffsetParentRelativeRectToViewportRelativeRect` mix zoomed and unzoomed pixels when the
floating element is placed against the window, which the console's zoom preference causes for
every menu, popover and tooltip: each opens scaled toward the top left by the zoom. Upstream fixed
it in floating-ui#3492 after 1.8.0. This converts the two rects the same way, and the overflow
`shift` reads stays in viewport pixels, so a menu pushed off an edge moves short by the zoom.
Delete this plugin once the console depends on a release with the fix. */
export default defineNuxtPlugin(() => {
  platform.getElementRects = async function (this: Platform, data) {
    const rects = await getElementRects.call(this, data)
    if (!(await isPlacedOnWindow(data.floating))) {
      return rects
    }

    // Measured in drawn pixels and written as `left` and `top` in CSS ones.
    const zoom = currentZoom(data.floating)
    const reference: Rect = {
      x: rects.reference.x / zoom,
      y: rects.reference.y / zoom,
      width: rects.reference.width / zoom,
      height: rects.reference.height / zoom,
    }
    return { ...rects, reference }
  } satisfies Platform['getElementRects']

  platform.convertOffsetParentRelativeRectToViewportRelativeRect = async function (
    this: Platform,
    options,
  ) {
    const viewport = await convertOffsetParentRelativeRectToViewportRelativeRect!.call(
      this,
      options,
    )
    if (options.elements == null || !(await isPlacedOnWindow(options.elements.floating))) {
      return viewport
    }

    const zoom = currentZoom(options.elements.floating)
    return {
      x: viewport.x + options.rect.x * (zoom - 1),
      y: viewport.y + options.rect.y * (zoom - 1),
      width: options.rect.width * zoom,
      height: options.rect.height * zoom,
    }
  } satisfies NonNullable<Platform['convertOffsetParentRelativeRectToViewportRelativeRect']>
})
