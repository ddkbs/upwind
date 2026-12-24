/** Compact score + combo pill that sits next to the telemetry pill. */
export class ScorePill {
  public readonly el: HTMLDivElement;
  private readonly scoreEl: HTMLSpanElement;
  private readonly comboEl: HTMLSpanElement;
  private lastScore = -1;
  private lastCombo = -1;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'hud-score';
    this.el.setAttribute('aria-label', 'Score');

    const label = document.createElement('span');
    label.className = 'hud-metric-label';
    label.textContent = 'Score';

    this.scoreEl = document.createElement('span');
    this.scoreEl.className = 'hud-score-value';
    this.scoreEl.textContent = '0';

    this.comboEl = document.createElement('span');
    this.comboEl.className = 'hud-combo';
    this.comboEl.textContent = '×1';

    this.el.append(label, this.scoreEl, this.comboEl);
  }

  public update(totalScore: number, combo: number): void {
    const score = Math.max(0, Math.round(totalScore));
    const mult = Math.max(1, Math.round(combo));
    if (score !== this.lastScore) {
      this.lastScore = score;
      this.scoreEl.textContent = score.toLocaleString('en-US');
    }
    if (mult !== this.lastCombo) {
      this.lastCombo = mult;
      this.comboEl.textContent = `×${mult}`;
      this.comboEl.classList.toggle('is-hot', mult > 1);
    }
  }
}
