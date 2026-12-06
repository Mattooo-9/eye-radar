class RadarSoundEngine {
  private soundEnabled = false;

  constructor() {
    this.soundEnabled = localStorage.getItem("eye-radar-sound-v2") === "true";
  }

  isSoundEnabled(): boolean {
    return this.soundEnabled;
  }

  toggleSound(): boolean {
    this.soundEnabled = !this.soundEnabled;
    localStorage.setItem("eye-radar-sound-v2", String(this.soundEnabled));
    return this.soundEnabled;
  }

  playRadarPing(): void {
    // Silent by design: no intrusive beeps or haptic vibrations
  }
}

export const soundEngine = new RadarSoundEngine();
