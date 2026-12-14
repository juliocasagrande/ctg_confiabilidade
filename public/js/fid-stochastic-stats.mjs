export function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    let x = state = (state + 0x6D2B79F5) >>> 0;
    x = Math.imul(x ^ x >>> 15, x | 1);
    x ^= x + Math.imul(x ^ x >>> 7, x | 61);
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
}

export function normalGenerator(random) {
  let spare;
  return () => {
    if (spare !== undefined) {
      const value = spare;
      spare = undefined;
      return value;
    }
    const radius = Math.sqrt(-2 * Math.log(1 - random()));
    const angle = 2 * Math.PI * random();
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
}

export function normalCdf(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.2316419 * z);
  const tail = Math.exp(-z * z / 2) * 0.3989422804014327 * t
    * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x < 0 ? tail : 1 - tail;
}

const NORMAL_NUM = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
const NORMAL_DEN = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857, 1];
const TAIL_NUM = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
const TAIL_DEN = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742, 1];
const polynomial = (coefficients, x) => coefficients.reduce((sum, coefficient) => sum * x + coefficient, 0);

export function normalQuantile(p) {
  if (p < 0.02425 || p > 0.97575) {
    const x = Math.sqrt(-2 * Math.log(Math.min(p, 1 - p)));
    return (p < 0.5 ? 1 : -1) * polynomial(TAIL_NUM, x) / polynomial(TAIL_DEN, x);
  }
  const x = p - 0.5;
  return x * polynomial(NORMAL_NUM, x * x) / polynomial(NORMAL_DEN, x * x);
}

export function gammaDraw(shape, random, normal) {
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal();
    const y = 1 + c * x;
    if (y <= 0) continue;
    const v = y * y * y;
    const u = random();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < x * x / 2 + d * (1 - v + Math.log(v))) return d * v;
  }
}

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406,
  12.5073432786869, -0.13857109526572, 9.98436957801957e-6, 1.50563273514931e-7];

function logGamma(shape) {
  const z = shape - 1;
  let sum = 0.9999999999998099;
  for (let i = 0; i < LANCZOS.length; i++) sum += LANCZOS[i] / (z + i + 1);
  const t = z + 7.5;
  return 0.9189385332046727 + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

function gammaCdf(a, x, logNorm) {
  if (x === 0) return 0;
  const scale = Math.exp(a * Math.log(x) - x - logNorm);
  if (x < a + 1) {
    let term = 1 / a;
    let sum = term;
    for (let i = 1; i <= 200; i++) {
      term *= x / (a + i);
      sum += term;
      if (term < sum * 1e-12) break;
    }
    return sum * scale;
  }
  let b = x + 1 - a;
  let c = 1e30;
  let d = 1 / b;
  let fraction = d;
  for (let i = 1; i <= 200; i++) {
    const coefficient = i * (a - i);
    b += 2;
    c = b + coefficient / c;
    d = 1 / (b + coefficient * d);
    const change = c * d;
    fraction *= change;
    if (Math.abs(change - 1) < 1e-12) break;
  }
  return 1 - scale * fraction;
}

function betaFraction(a, b, x) {
  let c = 1;
  let d = 1 / (1 - (a + b) * x / (a + 1));
  let fraction = d;
  for (let i = 1; i <= 100; i++) {
    const m = 2 * i;
    const even = i * (b - i) * x / ((a - 1 + m) * (a + m));
    c = 1 + even / c;
    d = 1 / (1 + even * d);
    fraction *= c * d;
    const odd = -(a + i) * (a + b + i) * x / ((a + m) * (a + 1 + m));
    c = 1 + odd / c;
    d = 1 / (1 + odd * d);
    const change = c * d;
    fraction *= change;
    if (Math.abs(change - 1) < 1e-12) break;
  }
  return fraction;
}

export function posteriorQuantile(posterior) {
  const { a, b, beta } = posterior;
  const logNorm = beta ? logGamma(a + b) - logGamma(a) - logGamma(b) : logGamma(a);
  const cdf = beta ? (x) => {
    const scale = Math.exp(logNorm + a * Math.log(x) + b * Math.log1p(-x));
    return x < (a + 1) / (a + b + 2)
      ? scale * betaFraction(a, b, x) / a
      : 1 - scale * betaFraction(b, a, 1 - x) / b;
  } : (x) => gammaCdf(a, x, logNorm);
  const density = beta
    ? (x) => Math.exp(logNorm + (a - 1) * Math.log(x) + (b - 1) * Math.log1p(-x))
    : (x) => Math.exp((a - 1) * Math.log(x) - x - logNorm);
  return (p) => {
    let lo = 0;
    let hi = beta ? 1 : a + 12 * Math.sqrt(a) + 30;
    const z = normalQuantile(p);
    const count = a + b;
    const initial = beta ? a / count + z * Math.sqrt(a * b / (count * count * (count + 1)))
      : a * Math.max(0.001, 1 - 1 / (9 * a) + z / (3 * Math.sqrt(a))) ** 3;
    let x = Math.max(1e-9, Math.min(hi - 1e-9, initial));
    for (let i = 0; i < 40; i++) {
      const error = cdf(x) - p;
      if (Math.abs(error) < 1e-11) break;
      if (error < 0) lo = x;
      else hi = x;
      const next = x - error / density(x);
      x = next > lo && next < hi ? next : (lo + hi) / 2;
    }
    return beta ? x : x / b;
  };
}

export function latinHypercube(posteriors, n, random) {
  return posteriors.map((posterior) => {
    const inverse = posteriorQuantile(posterior);
    const values = Float64Array.from({ length: n }, (_, i) => inverse((i + Math.max(Number.EPSILON, random())) / n));
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = values[i];
      values[i] = values[j];
      values[j] = swap;
    }
    return values;
  });
}

function selectAt(values, index, left) {
  let lo = left;
  let hi = values.length - 1;
  while (lo < hi) {
    const pivot = values[(lo + hi) >>> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (values[i] < pivot) i++;
      while (values[j] > pivot) j--;
      if (i <= j) {
        const swap = values[i];
        values[i++] = values[j];
        values[j--] = swap;
      }
    }
    if (index <= j) hi = j;
    else if (index >= i) lo = i;
    else break;
  }
}

export function distribution(values, upper = false) {
  const partitioned = values.slice();
  const probabilities = [0.05, 0.25, 0.5, 0.75, 0.9];
  const indexes = probabilities.map((p) => (partitioned.length - 1) * p);
  const count = Math.ceil(partitioned.length * 0.05);
  const edge = upper ? partitioned.length - count : count - 1;
  const positions = [...new Set([...indexes.flatMap((index) => [Math.floor(index), Math.ceil(index)]), edge])].sort((a, b) => a - b);
  let left = 0;
  for (const position of positions) {
    selectAt(partitioned, position, left);
    left = position + 1;
  }
  const [p05, p25, p50, p75, p90] = probabilities.map((p) => quantile(partitioned, p));
  const mass = partitioned.length * 0.05;
  let sum = partitioned[edge] * (mass - count + 1);
  const start = upper ? edge + 1 : 0;
  const end = upper ? partitioned.length : edge;
  for (let i = start; i < end; i++) sum += partitioned[i];
  return { p05, p25, p50, p75, p90, cvar95: sum / mass };
}

export function quantile(sorted, p) {
  const index = (sorted.length - 1) * p;
  const below = Math.floor(index);
  return sorted[below] + (sorted[Math.ceil(index)] - sorted[below]) * (index - below);
}

export function tailMean(sorted, p, upper = false) {
  const count = sorted.length * p;
  let total = 0;
  for (let i = 0; i < Math.ceil(count); i++) {
    total += sorted[upper ? sorted.length - 1 - i : i] * Math.min(1, count - i);
  }
  return total / count;
}

export function ranks(values) {
  const order = Array.from({ length: values.length }, (_, i) => i).sort((i, j) => values[i] - values[j]);
  const result = new Float64Array(values.length);
  for (let start = 0; start < order.length;) {
    let end = start + 1;
    while (end < order.length && values[order[end]] === values[order[start]]) end++;
    const rank = (start + end - 1) / 2;
    for (let i = start; i < end; i++) result[order[i]] = rank;
    start = end;
  }
  return result;
}

export function rankCorrelation(a, b) {
  const mean = (a.length - 1) / 2;
  let moment = 0;
  let varianceA = 0;
  let varianceB = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - mean;
    const db = b[i] - mean;
    moment += da * db;
    varianceA += da * da;
    varianceB += db * db;
  }
  return varianceA && varianceB ? moment / Math.sqrt(varianceA * varianceB) : 0;
}
