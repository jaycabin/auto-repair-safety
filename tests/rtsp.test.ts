import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jpegDimensions, parseJpegFrames } from '../src/main/rtsp';

const sample = readFileSync(join(__dirname, 'fixtures', 'sample-ppe.jpg'));

describe('RTSP JPEG 解析', () => {
  it('读取样例 JPEG 的宽高', () => {
    expect(jpegDimensions(sample)).toEqual({ width: 960, height: 641 });
  });

  it('拆分连续 JPEG 帧，并保留不完整的尾部', () => {
    const partial = sample.subarray(0, 256);
    const buffer = Buffer.concat([sample, sample, partial]);
    const { frames, rest } = parseJpegFrames(buffer);
    expect(frames).toHaveLength(2);
    expect(frames[0].equals(sample)).toBe(true);
    expect(frames[1].equals(sample)).toBe(true);
    expect(rest.equals(partial)).toBe(true);
  });

  it('分块到达时能拼接完整帧', () => {
    const first = sample.subarray(0, 500);
    const second = sample.subarray(500);
    const one = parseJpegFrames(Buffer.concat([first]));
    expect(one.frames).toHaveLength(0);
    expect(one.rest.length).toBe(500);
    const two = parseJpegFrames(Buffer.concat([one.rest, second]));
    expect(two.frames).toHaveLength(1);
    expect(two.frames[0].equals(sample)).toBe(true);
  });

  it('非法数据返回空且不崩溃', () => {
    const result = parseJpegFrames(Buffer.from('not a jpeg'));
    expect(result.frames).toHaveLength(0);
    expect(jpegDimensions(Buffer.from('not a jpeg'))).toBeNull();
  });
});
