// Offline BS.1770 integrated loudness at the player's fixed 44.1 kHz.
// K-weight each channel with a high shelf and high pass, then sum their energies.
class KWeight {
  private x1 = 0; private x2 = 0;
  private y1 = 0; private y2 = 0;
  private z1 = 0; private z2 = 0;

  sample(x: number) {
    const y = 1.53084123005 * x - 2.65097999515 * this.x1 + 1.16907907992 * this.x2
      + 1.66365511326 * this.y1 - 0.71259542807 * this.y2;
    const z = y - 2 * this.y1 + this.y2 + 1.98916967363 * this.z1 - 0.98919903579 * this.z2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    this.z2 = this.z1; this.z1 = z;
    return z * z;
  }
}

export class Loudness {
  private left = new KWeight();
  private right = new KWeight();
  private sum = 0;
  private count = 0;
  private hops: number[] = [];
  private blocks: number[] = [];

  // Overlapping 400 ms blocks stepped by 100 ms.
  sample(l: number, r: number) {
    this.sum += this.left.sample(l) + this.right.sample(r);
    if (++this.count < 4410) return;
    this.hops.push(this.sum / this.count);
    this.sum = this.count = 0;
    if (this.hops.length === 4) {
      this.blocks.push(this.hops.reduce((a, b) => a + b) / 4);
      this.hops.shift();
    }
  }

  integrated() {
    // Exclude silence below -70 LUFS, then blocks over 10 LU below the remaining mean.
    const mean = (gate: number) => {
      const kept = this.blocks.filter(v => v > gate);
      return kept.reduce((a, b) => a + b, 0) / Math.max(1, kept.length);
    };
    const floor = 10 ** ((-70 + 0.691) / 10);
    return -0.691 + 10 * Math.log10(mean(Math.max(floor, mean(floor) / 10)));
  }
}
