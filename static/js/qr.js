/**
 * Minimal pure-JS ISO/IEC 18004 QR Code generator (Byte mode, EC Level L, Versions 1-6).
 * Zero external dependencies or network requests. Renders crisp inline SVG.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// Level L specs for versions 1..6: [version, size, totalDataBytes, ecPerBlock, blocks, alignPos]
const QR_SPECS = [
  { v: 1, size: 21, dataBytes: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { v: 2, size: 25, dataBytes: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { v: 3, size: 29, dataBytes: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { v: 4, size: 33, dataBytes: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { v: 5, size: 37, dataBytes: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { v: 6, size: 41, dataBytes: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
];

function encodeCodewords(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const spec = QR_SPECS.find((s) => bytes.length <= s.dataBytes - 2);
  if (!spec) return null;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Mode: Byte (0100), 8-bit length (versions 1-9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataBytes * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  const pads = [0xec, 0x11];
  let pi = 0;
  while (data.length < spec.dataBytes) {
    data.push(pads[pi++ & 1]);
  }

  const blockSize = spec.dataBytes / spec.blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const out = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) out.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) out.push(ecBlocks[b][i]);
  }
  return { spec, codewords: out };
}

function buildMatrix(spec, codewords) {
  const n = spec.size;
  const mod = Array.from({ length: n }, () => new Uint8Array(n));
  const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

  const setFunc = (r, c, val) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    mod[r][c] = val ? 1 : 0;
    isFunc[r][c] = 1;
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunc(rr, cc, inOuter && (onBorder || inInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, (i & 1) === 0);
    setFunc(i, 6, (i & 1) === 0);
  }

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, n - 1 - i, 0);
    setFunc(n - 1 - i, 8, 0);
  }
  setFunc(n - 8, 8, 1);

  // Place data bits in zig-zag columns
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
        }
        mod[r][c] = bit;
        bitIdx++;
      }
    }
  }

  // Apply mask 0 ((r + c) % 2 === 0) and write EC Level L (01) + Mask 0 (000) format bits
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!isFunc[r][c] && ((r + c) & 1) === 0) {
        mod[r][c] ^= 1;
      }
    }
  }

  // Format bits for EC Level L (01), Mask 0 (000): 01000 -> BCH -> XOR 101010000010010 = 0x77c4
  const fmt = 0x77c4;
  for (let i = 0; i <= 5; i++) mod[8][i] = (fmt >> (14 - i)) & 1;
  mod[8][7] = (fmt >> 8) & 1;
  mod[8][8] = (fmt >> 7) & 1;
  mod[7][8] = (fmt >> 6) & 1;
  for (let i = 9; i < 15; i++) mod[14 - i][8] = (fmt >> (14 - i)) & 1;

  for (let i = 0; i < 8; i++) mod[8][n - 1 - i] = (fmt >> i) & 1;
  for (let i = 0; i < 7; i++) mod[n - 7 + i][8] = (fmt >> (14 - i)) & 1;

  return mod;
}

export function renderQrSvg(text, sizePx = 156) {
  const encoded = encodeCodewords(text);
  if (!encoded) return "";
  const matrix = buildMatrix(encoded.spec, encoded.codewords);
  const n = matrix.length;
  const quiet = 2;
  const viewSize = n + quiet * 2;
  const rects = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" aria-label="Código QR de Control Remoto"><rect width="${viewSize}" height="${viewSize}" fill="#ffffff" rx="2"/><path d="${rects.join("")}" fill="#0c0e14"/></svg>`;
}
