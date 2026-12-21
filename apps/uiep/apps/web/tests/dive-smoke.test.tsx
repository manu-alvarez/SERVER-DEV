import { test, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import Dives from '../src/pages/Dives'

test('SSR unsupported environment renders honest fallback without permission or capture', () => {
  const html = renderToStaticMarkup(createElement(Dives))
  expect(html).toContain('Captura no disponible aquí')
  expect(html).toContain('Sin sesión')
  expect(html).toContain('no contiene IA')
  expect(html).toContain('No se muestra ninguna captura.')
})
