import { describe, it, expect } from 'vitest';
import { parseInstanceFields } from './instanceFields';

describe('parseInstanceFields', () => {
  it('parses key:type:label entries separated by commas or newlines', () => {
    expect(parseInstanceFields('build:string:Build, storageGb:number:Storage')).toEqual([
      { key: 'build', type: 'string', label: 'Build' },
      { key: 'storageGb', type: 'number', label: 'Storage' },
    ]);
    expect(parseInstanceFields('ha:boolean:HA enabled\nbuild:string:Build')).toHaveLength(2);
  });

  it('falls back to the key as label and to string as type', () => {
    expect(parseInstanceFields('build')).toEqual([{ key: 'build', type: 'string', label: 'build' }]);
    expect(parseInstanceFields('build:weird')).toEqual([
      { key: 'build', type: 'string', label: 'build' },
    ]);
  });

  it('drops built-in keys, invalid keys and the 21st field', () => {
    expect(parseInstanceFields('version:string Version')).toEqual([]);
    expect(parseInstanceFields('activeUsers:number:Users')).toEqual([]);
    expect(parseInstanceFields('Bad Key:string:X')).toEqual([]);
    expect(parseInstanceFields('9lives:string:X')).toEqual([]);

    const many = Array.from({ length: 21 }, (_, i) => `f${i}:string:F${i}`).join(', ');
    expect(parseInstanceFields(many)).toHaveLength(20);
  });

  it('dedupes repeated keys, last one wins', () => {
    expect(parseInstanceFields('build:string:First, build:string:Second')).toEqual([
      { key: 'build', type: 'string', label: 'Second' },
    ]);
  });
});
