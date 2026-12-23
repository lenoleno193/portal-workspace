import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withApp } from './helper.js';

// 固定表示（position: sticky）に使う目印が、各画面に出ること
test('固定表示：枠の CSS と各画面の目印', async () => {
  await withApp({}, async ({ get }) => {
    const costs = (await get('/costs')).text;
    assert.match(costs, /\.stick \{ position: sticky/);
    assert.match(costs, /<div class="stick"><p class="tabs">[\s\S]*合計[\s\S]*<\/div><\/div><p>/);
    const appts = (await get('/appointments')).text;
    assert.equal((appts.match(/<section class="sect"><h2>/g) ?? []).length, 2);
    assert.match(appts, /\.sect > h2 \{ position: sticky/);
    const meds = (await get('/medicines')).text;
    assert.match(meds, /\.medview \.vsw \{[^}]*position: sticky/);
    assert.match(meds, /\.med\[open\] > summary \{ position: sticky/);
  });
});
