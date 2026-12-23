'use strict';
// Legacy appearance files can supply an accent, never a whole palette.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeAppearance } = require('../dist/main/appearance/AppearanceSchema');

test('legacy colours migrate once without overriding an explicit hex accent', () => {
  const legacy = {
    skinPreset: 'custom',
    customSkin: {
      light: { accent: '#112233', canvas: '#ffffff' },
      dark: { accent: '#AABBCC', surface: '#111111', radius: 16 },
    },
  };
  const result = normalizeAppearance({ ...legacy, theme: 'dark' });
  assert.equal(result.accent, '#aabbcc');
  assert.equal(normalizeAppearance({ ...legacy, theme: 'light' }).accent, '#112233');
  assert.equal(normalizeAppearance({ ...legacy, accent: '#123456' }).accent, '#123456');
  assert.deepEqual(result, normalizeAppearance({ theme: 'dark', accent: '#aabbcc' }));
  assert.deepEqual(normalizeAppearance(result), result);
});

test('invalid legacy palettes leave the selected accent intact', () => {
  for (const customSkin of [null, {}, { dark: null }, { dark: { accent: '#xyz' } }]) {
    assert.equal(normalizeAppearance({ skinPreset: 'custom', customSkin, accent: 'green' }).accent, 'green');
  }
});
