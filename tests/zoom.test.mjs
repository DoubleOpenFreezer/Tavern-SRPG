import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanZoom, zoomedCell, ZOOM_MAX } from '../src/ui/board-zoom.js';

test('缩放倍数限制在适合窗口到最大倍数之间，接近 1 倍时归位', () => {
    assert.deepEqual([undefined, 0.3, 1.01, 2, 99].map(cleanZoom), [1, 1, 1, 2, ZOOM_MAX]);
    assert.equal(zoomedCell(40, 1.5), 60);
    assert.equal(zoomedCell(40, undefined), 40);
});
