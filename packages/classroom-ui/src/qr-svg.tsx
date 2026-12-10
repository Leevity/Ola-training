import { useMemo } from 'react';

type Spec = {
  dataBytes: number;
  ecPerBlock: number;
  g1: [number, number];
  g2?: [number, number];
  align: number[];
};

/** ISO/IEC 18004 ECC-L specs for Versions 1–10 (supports UTF-8 payloads up to 271 bytes, covering otpauth URIs). */
const SPECS: Spec[] = [
  { dataBytes: 19, ecPerBlock: 7, g1: [1, 19], align: [] },
  { dataBytes: 34, ecPerBlock: 10, g1: [1, 34], align: [6, 18] },
  { dataBytes: 55, ecPerBlock: 15, g1: [1, 55], align: [6, 22] },
  { dataBytes: 80, ecPerBlock: 20, g1: [1, 80], align: [6, 26] },
  { dataBytes: 108, ecPerBlock: 26, g1: [1, 108], align: [6, 30] },
  { dataBytes: 136, ecPerBlock: 18, g1: [2, 68], align: [6, 34] },
  { dataBytes: 156, ecPerBlock: 20, g1: [2, 78], align: [6, 22, 38] },
  { dataBytes: 194, ecPerBlock: 24, g1: [2, 97], align: [6, 24, 42] },
  { dataBytes: 232, ecPerBlock: 30, g1: [2, 116], align: [6, 26, 46] },
  { dataBytes: 274, ecPerBlock: 18, g1: [2, 68], g2: [2, 69], align: [6, 28, 50] },
];

const gfMul = (a: number, b: number) => {
  let res = 0;
  let x = a;
  let y = b;
  while (y > 0) {
    if (y & 1) res ^= x;
    y >>= 1;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
  }
  return res;
};

function rsRemainder(data: number[], degree: number): number[] {
  let gen = [1];
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], root);
    }
    gen = next;
    root = gfMul(root, 2);
  }
  const rem = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] ^= gfMul(gen[i + 1], factor);
  }
  return rem;
}

export function encodeQrMatrix(text: string): boolean[][] | null {
  const utf8 = Array.from(new TextEncoder().encode(text));
  const versionIndex = SPECS.findIndex((spec, i) => utf8.length + (i + 1 >= 10 ? 3 : 2) <= spec.dataBytes);
  if (versionIndex < 0) return null;
  const version = versionIndex + 1;
  const spec = SPECS[versionIndex];

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(utf8.length, version >= 10 ? 16 : 8);
  for (const b of utf8) pushBits(b, 8);
  const maxBits = spec.dataBytes * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  for (let pad = 0; codewords.length < spec.dataBytes; pad++) {
    codewords.push(pad % 2 === 0 ? 0xec : 0x11);
  }

  const blocks: { data: number[]; ec: number[] }[] = [];
  let offset = 0;
  for (const group of [spec.g1, ...(spec.g2 ? [spec.g2] : [])]) {
    for (let b = 0; b < group[0]; b++) {
      const slice = codewords.slice(offset, offset + group[1]);
      offset += group[1];
      blocks.push({ data: slice, ec: rsRemainder(slice, spec.ecPerBlock) });
    }
  }
  const interleaved: number[] = [];
  const maxDataLen = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of blocks) if (i < b.data.length) interleaved.push(b.data[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const b of blocks) interleaved.push(b.ec[i]);
  }

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunc = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark;
    isFunc[r][c] = true;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFunc(r0 + dr, c0 + dc, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  for (const r of spec.align) {
    for (const c of spec.align) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
    if (i < 8) {
      setFunc(8, size - 1 - i, false);
      setFunc(size - 1 - i, 8, false);
    }
  }
  setFunc(size - 8, 8, true);

  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  const stream: number[] = [];
  for (const byte of interleaved) pushBitsTo(stream, byte, 8);
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunc[r][c]) {
          const dark = bitIdx < stream.length ? stream[bitIdx++] === 1 : false;
          modules[r][c] = (r + c) % 2 === 0 ? !dark : dark;
        }
      }
    }
  }

  const formatData = (0b01 << 3) | 0;
  let fRem = formatData;
  for (let i = 0; i < 10; i++) fRem = (fRem << 1) ^ ((fRem >>> 9) * 0x537);
  const fBits = ((formatData << 10) | fRem) ^ 0x5412;
  const fBit = (i: number) => ((fBits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) setFunc(8, i, fBit(i));
  setFunc(8, 7, fBit(6));
  setFunc(8, 8, fBit(7));
  setFunc(7, 8, fBit(8));
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, fBit(i));
  for (let i = 0; i < 8; i++) setFunc(size - 1 - i, 8, fBit(i));
  for (let i = 8; i < 15; i++) setFunc(8, size - 15 + i, fBit(i));

  return modules;
}

function pushBitsTo(out: number[], val: number, len: number) {
  for (let i = len - 1; i >= 0; i--) out.push((val >>> i) & 1);
}

export function TotpQrCode({ value, size = 168 }: { value: string; size?: number }) {
  const pathData = useMemo(() => {
    if (!value) return null;
    const matrix = encodeQrMatrix(value);
    if (!matrix) return null;
    const quiet = 3;
    const total = matrix.length + quiet * 2;
    let d = '';
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix.length; c++) {
        if (matrix[r][c]) d += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
    return { total, d };
  }, [value]);

  if (!pathData) return null;
  return (
    <div style={{ display: 'flex', justifyContent: 'center', margin: '12px 0' }}>
      <svg
        role="img"
        aria-label="二次验证绑定二维码"
        width={size}
        height={size}
        viewBox={`0 0 ${pathData.total} ${pathData.total}`}
        shapeRendering="crispEdges"
        style={{
          background: 'var(--surface, #ffffff)',
          border: '1px solid var(--line, #e4ebf6)',
          borderRadius: 'var(--radius, 12px)',
        }}
      >
        <rect width={pathData.total} height={pathData.total} fill="#ffffff" />
        <path d={pathData.d} fill="#172238" />
      </svg>
    </div>
  );
}
