import type { PlayerModel } from '../model';

// Opt-in local readout for phones without a remote console. These counters
// measure different stages. Neither sees glitches downstream of the browser.
export function showAudioDiagnostics(model: PlayerModel) {
  const panel = document.createElement('pre');
  panel.id = 'audio-debug';
  panel.style.cssText = 'position:fixed;bottom:0;left:0;margin:0;padding:4px;background:#000;color:#fff;' +
    'font:12px/1.3 monospace;pointer-events:none';
  document.body.append(panel);
  const { out } = model;
  const update = () => {
    const lines = [model.state + '  ' + model.position.toFixed(1) + ' s'];
    if ('ctx' in out) {
      const ctx = out.ctx as AudioContext & { playbackStats?: { underrunEvents: number } };
      const latency = ctx.outputLatency ? Math.round(1000 * ctx.outputLatency) + ' ms' : 'n/a';
      lines.push('Web Audio  ' + ctx.state + '  ' + ctx.sampleRate + ' Hz',
        'Stream gaps ' + out.underruns + '  Output gaps ' + (ctx.playbackStats?.underrunEvents ?? 'n/a'),
        'Output latency ' + latency);
    } else {
      lines.push('Media element  Waits ' + out.underruns);
    }
    const text = lines.join('\n');
    if (panel.textContent !== text) panel.textContent = text;
  };
  update();
  setInterval(update, 1000);
}
