/**
 * Engine configuration.
 *
 * Every numeric default below is PROVISIONAL: derived from geometry/anthropometry
 * or physical reasoning (stated per field), NOT tuned on real push-up data.
 * Tuning happens in M3 using recorded landmark traces. Do not treat these as validated.
 */
export interface EngineConfig {
  /** Pixel size of the frames the landmarks came from. Needed to undo normalized-axis distortion. */
  imageSize: { width: number; height: number };

  // --- Landmark quality ---
  /** Carried over from M0 (0.5). Not re-tuned. */
  visibilityThreshold: number;
  /** Below this shoulder width (px) the signal is noise-dominated (1-2 px jitter would exceed ~5%). */
  minShoulderWidthPx: number;
  /** Max landmark speed in shoulder-widths/s. A rep moves <=~1.5 sw per half-rep in >=0.4 s (~4 sw/s peak); 12 is ~3x margin, a glitch detector. */
  maxSpeedShoulderWidthsPerSec: number;
  /** A held shoulder-width scale may be reused this long when one shoulder drops out. */
  scaleHoldMs: number;
  /** Frame-gap floor when computing speed, avoids division blow-ups on near-duplicate timestamps. */
  minSpeedDtMs: number;
  /** Max wrist-above-shoulder (in shoulder widths) before the geometry is judged implausible. */
  maxInvertedSpan: number;
  /** Max shoulder-to-wrist 2D length in shoulder widths. Adult arm is ~1.5 sw; 3 is a loose 2x bound. */
  maxArmLengthShoulderWidths: number;

  // --- Calibration (user holds the top position) ---
  calibrationHoldMs: number;
  calibrationMinSamples: number;
  /** Max coefficient of variation of the arm-span signal during hold. */
  calibrationMaxCv: number;
  /** Fraction of calibration frames a side must be 'good' to be locked in. */
  calibrationMinSideCoverage: number;
  /** Longest single bad-tracking gap tolerated during calibration. PROVISIONAL: 400 ms, not tuned on real data. */
  calibrationMaxGapMs: number;
  /** Total bad-tracking time allowed inside one hold window, as a fraction of calibrationHoldMs (0.3 x 1500 = 450 ms).
   *  Must be at least calibrationMaxGapMs / calibrationHoldMs so one maximal gap fits. Stops repeated gaps adding up. PROVISIONAL. */
  calibrationMaxGapFraction: number;
  /** Min extended arm span in shoulder widths. Expected ~1.5 (arm ~0.6 m / shoulder width ~0.4 m); half of that. */
  calibrationMinTopSpan: number;
  /** Hip drop below shoulders, in shoulder widths, above which the pose looks upright (standing ~1.2, plank ~0.1). */
  plankMaxHipDrop: number;
  /** If true, calibration fails when hips are not visible. Default false: hip visibility from front view is unproven. */
  requireHipsForCalibration: boolean;

  // --- Smoothing ---
  /** EMA time constant. ~2 frames at 17 fps: damps jitter with <1 frame of added lag. */
  smoothingTauMs: number;

  // --- Rep state machine, ratios relative to calibrated top (1.0) ---
  /** At/above this the user is "at top". */
  topRatio: number;
  /** Below this the user has left the top (hysteresis below topRatio). */
  descendStartRatio: number;
  /** At/below this the user is at the bottom. Full depth is expected ~0.2-0.35; 0.6 is a conservative mid-depth. */
  bottomRatio: number;
  /** Above this the user has left the bottom (hysteresis above bottomRatio). */
  ascendStartRatio: number;
  /** A rep faster than this is rejected as noise. 4 phase changes need >= ~7 frames at 17 fps. */
  minRepMs: number;
  /** Tracking gap longer than this invalidates an in-progress rep and forces re-acquisition. */
  maxGapMs: number;
}

export const DEFAULT_CONFIG: EngineConfig = {
  imageSize: { width: 640, height: 480 },
  visibilityThreshold: 0.5,
  minShoulderWidthPx: 32,
  maxSpeedShoulderWidthsPerSec: 12,
  scaleHoldMs: 500,
  minSpeedDtMs: 33,
  maxInvertedSpan: 0.25,
  maxArmLengthShoulderWidths: 3,
  calibrationHoldMs: 1500,
  calibrationMinSamples: 12,
  calibrationMaxCv: 0.1,
  calibrationMinSideCoverage: 0.8,
  calibrationMaxGapMs: 400,
  calibrationMaxGapFraction: 0.3,
  calibrationMinTopSpan: 0.75,
  plankMaxHipDrop: 0.6,
  requireHipsForCalibration: false,
  smoothingTauMs: 100,
  topRatio: 0.85,
  descendStartRatio: 0.8,
  bottomRatio: 0.6,
  ascendStartRatio: 0.68,
  minRepMs: 400,
  maxGapMs: 500,
};

export function mergeConfig(overrides: Partial<EngineConfig> = {}): EngineConfig {
  const c = { ...DEFAULT_CONFIG, ...overrides };
  if (!(c.bottomRatio < c.ascendStartRatio && c.ascendStartRatio < c.descendStartRatio && c.descendStartRatio < c.topRatio)) {
    throw new Error("Invalid thresholds: need bottomRatio < ascendStartRatio < descendStartRatio < topRatio");
  }
  return c;
}
