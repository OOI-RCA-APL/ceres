import { describe, expect, it } from 'vitest'

import {
  arrangedPage,
  type CarouselWidget,
  collectLayouts,
  createButtonBar,
  createWidget,
  flexPlacement,
  getWidgetInfo,
  type LayoutArrange,
  layoutsWithin,
  pagesOf,
  planWidgetsGroup,
  planWidgetsInsert,
  planWidgetsMove,
  planWidgetUngroup,
  resolveWidths,
  rootLayoutId,
  type TabsWidget,
  type Widget,
  type WidgetGroupSide,
  type WidgetPage,
  type WidgetRow,
  widgetWidthSubdivisions,
  withFreshIds,
  withFreshPage,
} from '@/workspace'

/** A widget of no particular kind, named after its ID so a layout reads as what it holds. */
function widget(id: string, width: number = widgetWidthSubdivisions): Widget {
  return { id, type: 'logs', name: id, width, restricted: false, filter: {} } as Widget
}

function row(id: string, ...widgets: Widget[]): WidgetRow {
  return { id, height: 250, collapsed: false, widgets }
}

function carousel(id: string, slides: { id: string; layout: WidgetRow[] }[]): CarouselWidget {
  return {
    id,
    type: 'carousel',
    name: id,
    width: widgetWidthSubdivisions,
    restricted: false,
    frameless: false,
    interval: 15,
    autoplay: false,
    expand: 'last',
    shrink: false,
    slides: slides.map((slide) => ({
      id: slide.id,
      name: '',
      arrange: 'rows',
      layout: slide.layout,
    })),
  }
}

function tabs(id: string, pages: { id: string; layout: WidgetRow[] }[]): TabsWidget {
  return {
    id,
    type: 'tabs',
    name: id,
    width: widgetWidthSubdivisions,
    restricted: false,
    frameless: false,
    fill: false,
    expand: 'last',
    shrink: false,
    tabs: pages.map((page) => ({ id: page.id, name: '', arrange: 'rows', layout: page.layout })),
  }
}

/** A button, the one kind a flex page takes. */
function button(id: string): Widget {
  return { ...createWidget('button'), id, name: id }
}

/** The layouts a plan settles on, as rows of widget IDs. */
function shapeOf(plan: { layouts: Record<string, { widgets: string[] }[]> } | null) {
  if (plan == null) {
    return null
  }

  return Object.fromEntries(
    Object.entries(plan.layouts).map(([id, rows]) => [id, rows.map((current) => current.widgets)]),
  )
}

function layoutsOf(root: WidgetRow[]): Map<string, WidgetRow[]> {
  return new Map(collectLayouts(root, () => {}).map((layout) => [layout.id, layout.rows]))
}

describe('resolveWidths', () => {
  it('leaves a row that already fills its width alone', () => {
    expect(resolveWidths([60, 60])).toEqual([60, 60])
  })

  it('spreads the difference over every width by default', () => {
    expect(resolveWidths([120, 120])).toEqual([60, 60])
  })

  it('holds the named widths and takes the difference from the rest', () => {
    expect(resolveWidths([60, 60, 60], 0)).toEqual([60, 30, 30])
  })

  it('takes the difference only from what follows, when asked to', () => {
    expect(resolveWidths([30, 60, 60], 1, 'after')).toEqual([30, 60, 30])
  })

  it('has nothing to say about an empty row', () => {
    expect(resolveWidths([])).toEqual([])
  })

  it('never squeezes a width below the floor, whatever the excess asks', () => {
    // The even spread alone would take the first width to -75.
    expect(resolveWidths([30, 300])).toEqual([1, 119])
  })

  it('repairs a row already holding a negative width', () => {
    const resolved = resolveWidths([170, -50])

    expect(resolved.every((width) => width >= 1)).toBe(true)
    expect(resolved.reduce((sum, current) => sum + current, 0)).toBe(120)
  })

  it('keeps the total exact when the shares round unevenly', () => {
    const resolved = resolveWidths([40, 40, 41])

    expect(resolved.reduce((sum, current) => sum + current, 0)).toBe(120)
  })

  it('holds the floor for widths after the handle', () => {
    const resolved = resolveWidths([115, 30, 5], 0, 'after')

    expect(resolved[0]).toBe(115)
    expect(resolved.slice(1).every((width) => width >= 1)).toBe(true)
    expect(resolved.reduce((sum, current) => sum + current, 0)).toBe(120)
  })
})

describe('pagesOf', () => {
  it('finds none on a widget that holds no layouts', () => {
    expect(pagesOf(widget('a'))).toEqual([])
  })

  it('finds the slides of a carousel', () => {
    const holder = carousel('holder', [{ id: 's1', layout: [] }])

    expect(pagesOf(holder).map((page) => page.id)).toEqual(['s1'])
  })

  it('finds the pages of a tab strip', () => {
    const holder = tabs('holder', [
      { id: 't1', layout: [] },
      { id: 't2', layout: [] },
    ])

    expect(pagesOf(holder).map((page) => page.id)).toEqual(['t1', 't2'])
  })
})

describe('collectLayouts', () => {
  it('names the workspace layout first', () => {
    const root = [row('r1', widget('a'))]

    expect(collectLayouts(root, () => {}).map((layout) => layout.id)).toEqual([rootLayoutId])
  })

  it('finds the layouts a carousel carries, however deep they are', () => {
    const inner = carousel('inner', [{ id: 'inner-1', layout: [row('r3', widget('c'))] }])
    const outer = carousel('outer', [
      { id: 'outer-1', layout: [row('r2', widget('b'), inner)] },
      { id: 'outer-2', layout: [] },
    ])

    expect(collectLayouts([row('r1', outer)], () => {}).map((layout) => layout.id)).toEqual([
      rootLayoutId,
      'outer-1',
      'inner-1',
      'outer-2',
    ])
  })

  it('finds the pages of a tab strip the same way it finds a slide', () => {
    const holder = tabs('holder', [
      { id: 't1', layout: [row('r2', widget('b'))] },
      { id: 't2', layout: [] },
    ])

    expect(collectLayouts([row('r1', holder)], () => {}).map((layout) => layout.id)).toEqual([
      rootLayoutId,
      't1',
      't2',
    ])
  })

  it('writes a slide back where it came from', () => {
    const holder = carousel('holder', [{ id: 's1', layout: [row('r2', widget('b'))] }])

    const layout = collectLayouts([row('r1', holder)], () => {}).find(
      (current) => current.id === 's1',
    )
    layout?.set([row('r9', widget('z'))])

    expect(holder.slides[0]?.layout.map((current) => current.id)).toEqual(['r9'])
  })
})

describe('layoutsWithin', () => {
  it('finds nothing inside a widget that holds no layouts', () => {
    expect([...layoutsWithin([widget('a')])]).toEqual([])
  })

  it('finds the layouts a tab strip carries', () => {
    const holder = tabs('holder', [
      { id: 't1', layout: [] },
      { id: 't2', layout: [] },
    ])

    expect([...layoutsWithin([holder])].sort()).toEqual(['t1', 't2'])
  })

  it('finds every layout a carousel carries, including nested ones', () => {
    const inner = carousel('inner', [{ id: 'inner-1', layout: [] }])
    const outer = carousel('outer', [{ id: 'outer-1', layout: [row('r1', inner)] }])

    expect([...layoutsWithin([outer])].sort()).toEqual(['inner-1', 'outer-1'])
  })
})

describe('withFreshIds', () => {
  it('renames the widget', () => {
    expect(withFreshIds(widget('a')).id).not.toBe('a')
  })

  it('renames the slides a carousel carries and everything on them', () => {
    const original = carousel('outer', [{ id: 'outer-1', layout: [row('r1', widget('a'))] }])
    const copy = withFreshIds(original) as CarouselWidget

    expect(copy.slides[0]?.id).not.toBe('outer-1')
    expect(copy.slides[0]?.layout[0]?.id).not.toBe('r1')
    expect(copy.slides[0]?.layout[0]?.widgets[0]?.id).not.toBe('a')
  })

  it('renames the pages of a tab strip and everything on them', () => {
    const original = tabs('holder', [{ id: 't1', layout: [row('r1', widget('a'))] }])
    const copy = withFreshIds(original) as TabsWidget

    expect(copy.tabs[0]?.id).not.toBe('t1')
    expect(copy.tabs[0]?.layout[0]?.widgets[0]?.id).not.toBe('a')
  })

  it('leaves the widget it copied untouched', () => {
    const original = carousel('outer', [{ id: 'outer-1', layout: [row('r1', widget('a'))] }])
    withFreshIds(original)

    expect(original.slides[0]?.id).toBe('outer-1')
    expect(original.slides[0]?.layout[0]?.widgets[0]?.id).toBe('a')
  })
})

describe('arrangedPage', () => {
  const page = (arrange: LayoutArrange, ...rows: WidgetRow[]): WidgetPage => ({
    id: 'p',
    name: '',
    arrange,
    layout: rows,
  })
  const idsOf = (arranged: WidgetPage | null) =>
    arranged?.layout.map((current) => current.widgets.map((held) => held.id))

  it('runs rows together into the one row a flex page holds, sized to its contents', () => {
    const arranged = arrangedPage(
      page('rows', row('r1', button('a'), button('b')), row('r2', button('c'))),
      'flex',
    )

    expect(arranged?.arrange).toBe('flex')
    expect(idsOf(arranged)).toEqual([['a', 'b', 'c']])
    expect(arranged?.layout[0]?.height).toBe('auto')
  })

  it('refuses flex while a widget takes a share of the width', () => {
    expect(arrangedPage(page('rows', row('r1', button('a'), widget('b'))), 'flex')).toBeNull()
  })

  it('turns a flex page into one row the widgets share evenly', () => {
    const arranged = arrangedPage(page('flex', row('r1', button('a'), button('b'))), 'rows')

    expect(idsOf(arranged)).toEqual([['a', 'b']])
    expect(arranged?.layout[0]?.widgets.map((held) => held.width)).toEqual([60, 60])
  })
})

describe('flexPlacement', () => {
  const rows = [row('r1', button('a'), button('b'))]

  it('puts a row opened above the one row at its start', () => {
    expect(flexPlacement(rows, { layout: 'p', row: 0, column: null })).toEqual({
      layout: 'p',
      row: 0,
      column: 0,
    })
  })

  it('puts a row opened below the one row at its end', () => {
    expect(flexPlacement(rows, { layout: 'p', row: 1, column: null })).toEqual({
      layout: 'p',
      row: 0,
      column: 2,
    })
  })

  it('opens the one row in an empty page', () => {
    expect(flexPlacement([], { layout: 'p', row: 3, column: 1 })).toEqual({
      layout: 'p',
      row: 0,
      column: null,
    })
  })
})

describe('withFreshPage', () => {
  it('renames the page and everything on it', () => {
    const original = { id: 'p1', name: 'Overview', layout: [row('r1', widget('a'))] }
    const copy = withFreshPage(original)

    expect(copy.id).not.toBe('p1')
    expect(copy.layout[0]?.id).not.toBe('r1')
    expect(copy.layout[0]?.widgets[0]?.id).not.toBe('a')
  })

  it('keeps the name it was given, which is not a name anything answers to', () => {
    expect(withFreshPage({ id: 'p1', name: 'Overview', layout: [] }).name).toBe('Overview')
  })

  it('leaves the page it copied untouched', () => {
    const original = { id: 'p1', name: '', layout: [row('r1', widget('a'))] }
    withFreshPage(original)

    expect(original.layout[0]?.widgets[0]?.id).toBe('a')
  })
})

describe('planWidgetsMove', () => {
  it('says nothing about widgets no layout holds', () => {
    expect(planWidgetsMove(layoutsOf([row('r1', widget('a'))]), ['nowhere'], null)).toBeNull()
  })

  it('plans the removal alone when nowhere has been chosen', () => {
    const layouts = layoutsOf([row('r1', widget('a'), widget('b')), row('r2', widget('c'))])

    expect(shapeOf(planWidgetsMove(layouts, ['a'], null))).toEqual({ root: [['b'], ['c']] })
  })

  it('drops a row the move empties', () => {
    const layouts = layoutsOf([row('r1', widget('a')), row('r2', widget('b'))])

    expect(shapeOf(planWidgetsMove(layouts, ['a'], null))).toEqual({ root: [['b']] })
  })

  describe('onto a widget', () => {
    const group = (side: WidgetGroupSide) => ({
      layout: rootLayoutId,
      row: 0,
      column: null,
      group: { target: 'b', side, holder: createButtonBar([]) },
    })
    const grouped = (side: WidgetGroupSide) => {
      const layouts = layoutsOf([row('r1', button('a'), button('b')), row('r2', widget('c'))])
      const plan = planWidgetsMove(layouts, ['a'], group(side))
      const holder = plan?.created?.[0]

      return {
        shape: shapeOf(plan),
        holder: holder?.id,
        members: pagesOf(holder as Widget)[0]?.layout[0]?.widgets.map((held) => held.id),
        width: holder == null ? null : plan?.widths[holder.id],
      }
    }

    it('puts a section holding both where the widget stood, taking its share of the row', () => {
      const { shape, holder, width } = grouped('after')

      expect(shape).toEqual({ root: [[holder], ['c']] })
      expect(width).toBe(widgetWidthSubdivisions)
    })

    it('puts the carried widget on the side it was dropped', () => {
      expect(grouped('after').members).toEqual(['b', 'a'])
      expect(grouped('before').members).toEqual(['a', 'b'])
    })
  })

  it('takes widgets out of every layout holding them', () => {
    const holder = tabs('holder', [{ id: 'p1', layout: [row('r2', widget('b'), widget('c'))] }])
    const layouts = layoutsOf([row('r1', holder, widget('a'))])
    const plan = planWidgetsMove(layouts, ['a', 'b'], { layout: 'p1', row: 0, column: 1 })

    expect(shapeOf(plan)).toEqual({ root: [['holder']], p1: [['c', 'a', 'b']] })
  })

  it('joins a row it is dropped into', () => {
    const layouts = layoutsOf([row('r1', widget('a')), row('r2', widget('b'))])
    const plan = planWidgetsMove(layouts, ['a'], { layout: rootLayoutId, row: 0, column: 1 })

    expect(shapeOf(plan)).toEqual({ root: [['b', 'a']] })
  })

  it('opens a row of its own where a seam was chosen', () => {
    const layouts = layoutsOf([row('r1', widget('a'), widget('b'))])
    const plan = planWidgetsMove(layouts, ['a'], { layout: rootLayoutId, row: 1, column: null })

    expect(shapeOf(plan)).toEqual({ root: [['b'], ['a']] })
  })

  it('shares a joined row out evenly', () => {
    const layouts = layoutsOf([row('r1', widget('a')), row('r2', widget('b'))])
    const plan = planWidgetsMove(layouts, ['a'], { layout: rootLayoutId, row: 0, column: 1 })

    expect(plan == null ? null : ['b', 'a'].map((id) => plan.widths[id])).toEqual([60, 60])
  })

  it('carries a widget into a carousel slide, naming both layouts', () => {
    const holder = carousel('holder', [{ id: 's1', layout: [row('r2', widget('b'))] }])
    const layouts = layoutsOf([row('r1', holder), row('r3', widget('a'))])
    const plan = planWidgetsMove(layouts, ['a'], { layout: 's1', row: 0, column: 1 })

    expect(shapeOf(plan)).toEqual({ root: [['holder']], s1: [['b', 'a']] })
  })

  it('carries a widget back out of a slide into the workspace', () => {
    const holder = carousel('holder', [{ id: 's1', layout: [row('r2', widget('b'), widget('c'))] }])
    const layouts = layoutsOf([row('r1', holder)])
    const plan = planWidgetsMove(layouts, ['b'], { layout: rootLayoutId, row: 1, column: null })

    expect(shapeOf(plan)).toEqual({ root: [['holder'], ['b']], s1: [['c']] })
  })

  it('refuses to put a carousel onto a slide of its own', () => {
    const holder = carousel('holder', [{ id: 's1', layout: [row('r2', widget('b'))] }])
    const layouts = layoutsOf([row('r1', holder)])

    expect(planWidgetsMove(layouts, ['holder'], { layout: 's1', row: 0, column: 1 })).toBeNull()
  })

  it('refuses to put a tab strip onto a page of its own', () => {
    const holder = tabs('holder', [{ id: 't1', layout: [row('r2', widget('b'))] }])
    const layouts = layoutsOf([row('r1', holder)])

    expect(planWidgetsMove(layouts, ['holder'], { layout: 't1', row: 0, column: 1 })).toBeNull()
  })

  it('carries a widget into a tab strip page', () => {
    const holder = tabs('holder', [{ id: 't1', layout: [row('r2', widget('b'))] }])
    const layouts = layoutsOf([row('r1', holder), row('r3', widget('a'))])
    const plan = planWidgetsMove(layouts, ['a'], { layout: 't1', row: 0, column: 1 })

    expect(shapeOf(plan)).toEqual({ root: [['holder']], t1: [['b', 'a']] })
  })

  it('refuses a row that is not there to drop into', () => {
    const layouts = layoutsOf([row('r1', widget('a'), widget('b'))])

    expect(planWidgetsMove(layouts, ['a'], { layout: rootLayoutId, row: 9, column: 0 })).toBeNull()
  })

  it('leaves a row sized to its contents so when a widget joins it', () => {
    const layouts = layoutsOf([
      { ...row('r1', widget('a')), height: 'auto' },
      row('r2', widget('b')),
    ])
    const plan = planWidgetsMove(layouts, ['b'], { layout: rootLayoutId, row: 0, column: 1 })

    expect(plan?.layouts[rootLayoutId]?.map((current) => current.height)).toEqual(['auto'])
  })
})

describe('planWidgetsInsert', () => {
  const at = { layout: rootLayoutId, row: 1, column: null }

  it('opens a row sized to its contents for widgets that fit them', () => {
    const plan = planWidgetsInsert(layoutsOf([row('r1')]), [createWidget('procedures')], at)

    expect(plan?.layouts[rootLayoutId]?.map((current) => current.height)).toEqual([250, 'auto'])
  })

  it('opens a row at the opening height of a widget that fills its box', () => {
    const widgets = [createWidget('procedures'), createWidget('chart')]
    const plan = planWidgetsInsert(layoutsOf([row('r1')]), widgets, at)

    expect(plan?.layouts[rootLayoutId]?.[1]?.height).toBe(
      getWidgetInfo('chart').options.initialHeight,
    )
  })
})

describe('planWidgetsGroup', () => {
  it('says nothing about widgets the layout does not hold', () => {
    expect(planWidgetsGroup([row('r1', widget('a'))], ['nowhere'], 'tabs', 'widget')).toBeNull()
  })

  it('stands the holder where the taken widget stood, at the width it held', () => {
    const rows = [row('r1', widget('a', 40), widget('b', 40), widget('c', 40))]
    const plan = planWidgetsGroup(rows, ['b'], 'tabs', 'widget')

    expect(plan?.rows.map((current) => current.widgets.map((held) => held.id))).toEqual([
      ['a', plan?.holder.id, 'c'],
    ])
    expect(plan?.holder.type).toBe('tabs')
    expect(plan?.holder.width).toBe(40)
  })

  it('lands the taken widget on one page, spread over the full width', () => {
    const rows = [row('r1', widget('a', 40), widget('b', 80))]
    const plan = planWidgetsGroup(rows, ['a'], 'carousel', 'widget')
    const pages = plan == null ? [] : pagesOf(plan.holder)

    expect(plan?.holder.type).toBe('carousel')
    expect(pages.length).toBe(1)
    expect(pages[0]?.layout.map((current) => current.widgets.map((held) => held.id))).toEqual([
      ['a'],
    ])
    expect(pages[0]?.layout[0]?.widgets[0]?.width).toBe(widgetWidthSubdivisions)
  })

  it('deals a page per widget, named after it, in layout order', () => {
    const rows = [
      row('r1', widget('a', 60), widget('b', 60)),
      row('r2', widget('c', 40), widget('d', 40), widget('e', 40)),
    ]
    const plan = planWidgetsGroup(rows, ['b', 'c', 'e'], 'tabs', 'widget')
    const pages = plan == null ? [] : pagesOf(plan.holder)

    expect(pages.map((page) => page.name)).toEqual(['b', 'c', 'e'])
    const shapes = pages.map((page) =>
      page.layout.map((current) => current.widgets.map((held) => held.id)),
    )
    expect(shapes).toEqual([[['b']], [['c']], [['e']]])
    expect(pages.flatMap((page) => page.layout[0]?.widgets.map((held) => held.width))).toEqual([
      120, 120, 120,
    ])
  })

  it('deals a page per source row, keeping neighbours together', () => {
    const rows = [
      row('r1', widget('a', 60), widget('b', 60)),
      row('r2', widget('c', 40), widget('d', 40), widget('e', 40)),
    ]
    const plan = planWidgetsGroup(rows, ['a', 'b', 'c', 'd'], 'tabs', 'row')
    const pages = plan == null ? [] : pagesOf(plan.holder)

    const shapes = pages.map((page) =>
      page.layout.map((current) => current.widgets.map((held) => held.id)),
    )
    expect(shapes).toEqual([[['a', 'b']], [['c', 'd']]])
  })

  it('gathers everything onto one page, a page row per source row, keeping heights', () => {
    const rows = [
      row('r1', widget('a', 60), widget('b', 60)),
      row('r2', widget('c', 40), widget('d', 40), widget('e', 40)),
    ]
    const plan = planWidgetsGroup(rows, ['b', 'c'], 'tabs', 'none')
    const pages = plan == null ? [] : pagesOf(plan.holder)

    expect(plan?.rows.map((current) => current.widgets.map((held) => held.id))).toEqual([
      ['a', plan?.holder.id],
      ['d', 'e'],
    ])
    expect(pages.length).toBe(1)
    expect(pages[0]?.layout.map((current) => current.widgets.map((held) => held.id))).toEqual([
      ['b'],
      ['c'],
    ])
    expect(pages[0]?.layout[0]?.height).toBe(250)
  })

  it('opens a section alone in its row sized to what it holds', () => {
    const rows = [row('r1', widget('a')), row('r2', widget('b')), row('r3', widget('c'))]
    const plan = planWidgetsGroup(rows, ['a', 'b'], 'section', 'none')

    expect(plan?.rows.map((current) => current.height)).toEqual(['auto', 250])
    expect(pagesOf(plan!.holder)).toHaveLength(1)
  })

  it('opens a carousel alone in its row at its opening height', () => {
    const rows = [row('r1', widget('a')), row('r2', widget('b'))]
    const plan = planWidgetsGroup(rows, ['a', 'b'], 'carousel', 'none')

    expect(plan?.rows.map((current) => current.height)).toEqual([250])
  })

  it('leaves a section sharing its row at the row height', () => {
    const rows = [row('r1', widget('a', 60), widget('b', 60)), row('r2', widget('c'))]
    const plan = planWidgetsGroup(rows, ['b', 'c'], 'section', 'none')

    expect(plan?.rows[0]?.height).toBe(250)
  })

  it('fills a shared page row in the proportions the widgets held', () => {
    const rows = [row('r1', widget('a', 40), widget('b', 20), widget('c', 60))]
    const plan = planWidgetsGroup(rows, ['a', 'b'], 'tabs', 'row')
    const pages = plan == null ? [] : pagesOf(plan.holder)

    expect(pages[0]?.layout[0]?.widgets.map((held) => held.width)).toEqual([80, 40])
  })

  it('deals a page row out evenly when a stored width is not positive', () => {
    // A workspace can carry a broken width, and scaling proportions would only amplify it.
    const rows = [row('r1', widget('a', 97), widget('b', -82))]
    const plan = planWidgetsGroup(rows, ['a', 'b'], 'tabs', 'none')
    const pages = plan == null ? [] : pagesOf(plan.holder)

    expect(pages[0]?.layout[0]?.widgets.map((held) => held.width)).toEqual([60, 60])
  })

  it('lands the taken widgets without frames when asked to', () => {
    const rows = [row('r1', widget('a', 60), widget('b', 60))]
    const plan = planWidgetsGroup(rows, ['a', 'b'], 'tabs', 'widget', true)
    const pages = plan == null ? [] : pagesOf(plan.holder)

    expect(pages.flatMap((page) => page.layout[0]?.widgets.map((held) => held.frameless))).toEqual([
      true,
      true,
    ])
  })

  it('takes a whole row as one full-width holder', () => {
    const rows = [row('r1', widget('a', 60), widget('b', 60)), row('r2', widget('c'))]
    const plan = planWidgetsGroup(rows, ['a', 'b'], 'tabs', 'widget')

    expect(plan?.rows.map((current) => current.widgets.map((held) => held.id))).toEqual([
      [plan?.holder.id],
      ['c'],
    ])
    expect(plan?.holder.width).toBe(widgetWidthSubdivisions)
  })

  it('closes a row the taking empties', () => {
    const rows = [row('r1', widget('a')), row('r2', widget('b')), row('r3', widget('c'))]
    const plan = planWidgetsGroup(rows, ['a', 'b'], 'tabs', 'widget')

    expect(plan?.rows.map((current) => current.widgets.map((held) => held.id))).toEqual([
      [plan?.holder.id],
      ['c'],
    ])
  })
})

describe('planWidgetUngroup', () => {
  it('says nothing about a widget the layout does not hold', () => {
    expect(planWidgetUngroup([row('r1', widget('a'))], 'nowhere')).toBeNull()
  })

  it('says nothing about a widget that holds no pages', () => {
    expect(planWidgetUngroup([row('r1', widget('a'))], 'a')).toBeNull()
  })

  it('stands the pages rows where the widget stood, as they are', () => {
    const holder = tabs('holder', [
      { id: 't1', layout: [row('p1', widget('a', 60), widget('b', 60)), row('p2', widget('c'))] },
    ])
    const plan = planWidgetUngroup([row('r1', widget('x')), row('r2', holder)], 'holder')

    expect(plan?.rows.map((current) => current.widgets.map((held) => held.id))).toEqual([
      ['x'],
      ['a', 'b'],
      ['c'],
    ])
    expect(plan?.released.map((held) => held.id)).toEqual(['a', 'b', 'c'])
  })

  it('flattens several pages in page order', () => {
    const holder = carousel('holder', [
      { id: 's1', layout: [row('p1', widget('a'))] },
      { id: 's2', layout: [row('p2', widget('b'))] },
    ])
    const plan = planWidgetUngroup([row('r1', holder)], 'holder')

    expect(plan?.rows.map((current) => current.widgets.map((held) => held.id))).toEqual([
      ['a'],
      ['b'],
    ])
  })

  it('keeps a shared row ahead of what comes out, spread back over its width', () => {
    const holder = tabs('holder', [{ id: 't1', layout: [row('p1', widget('a'))] }])
    holder.width = 60
    const plan = planWidgetUngroup([row('r1', widget('x', 60), holder)], 'holder')

    expect(plan?.rows.map((current) => current.widgets.map((held) => held.id))).toEqual([
      ['x'],
      ['a'],
    ])
    expect(plan?.rows[0]?.widgets[0]?.width).toBe(widgetWidthSubdivisions)
  })
})
