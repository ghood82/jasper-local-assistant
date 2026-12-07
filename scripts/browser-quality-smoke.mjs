import assert from 'node:assert/strict';
import { buildBrowserQualityReport } from '../server/generatedApps/browserValidator.mjs';

{
  const report = buildBrowserQualityReport({
    projectId: 'notes-tool',
    projectType: 'tool',
    metrics: {
      title: 'Notes Tool',
      paintedPixels: 0,
      textLength: 240,
      textSample: 'Notes Tool Add note Clear note',
      buttons: 2,
      visibleCanvasCount: 0,
      gridCellCount: 0,
      consoleErrors: [],
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.qualityProfile, 'static-app');
}

{
  const report = buildBrowserQualityReport({
    projectId: 'tetris-game',
    projectType: 'game',
    interacted: true,
    beforeMetrics: { canvasSignature: 'before' },
    metrics: {
      title: 'Tetris',
      paintedPixels: 1200,
      textLength: 80,
      textSample: 'Tetris Score 0',
      buttons: 1,
      visibleCanvasCount: 1,
      largestCanvas: { clientWidth: 240, clientHeight: 480, aspect: 2 },
      canvasSignature: 'after',
      gridCellCount: 0,
      consoleErrors: [],
      overlayHidden: true,
    },
  });
  assert.equal(report.ok, false);
  assert.equal(report.qualityProfile, 'tetris');
  assert.ok(report.qualityFailures.some(check => check.id === 'tetris_hud'));
  assert.ok(report.qualityFailures.some(check => check.id === 'tetris_next_piece'));
  assert.ok(report.qualityFailures.some(check => check.id === 'tetris_expected_controls'));
}

{
  const report = buildBrowserQualityReport({
    projectId: 'tetris-game',
    projectType: 'game',
    interacted: true,
    beforeMetrics: { canvasSignature: 'before' },
    metrics: {
      title: 'Tetris',
      paintedPixels: 2400,
      textLength: 420,
      textSample: 'Tetris Score Lines Level Next Hold Controls Left Right Rotate Space Drop Start Restart Pause',
      buttons: 3,
      visibleCanvasCount: 2,
      largestCanvas: { clientWidth: 240, clientHeight: 480, aspect: 2 },
      canvasSignature: 'after',
      gridCellCount: 0,
      consoleErrors: [],
      overlayHidden: true,
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.qualityProfile, 'tetris');
  assert.equal(report.qualityFailures.length, 0);
  assert.equal(report.canvasChanged, true);
}

console.log('Browser quality smoke checks passed.');
