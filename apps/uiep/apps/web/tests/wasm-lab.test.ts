import { describe, expect, it } from 'vitest'
import { parseWasmArgs } from '../src/pages/engineering/WasmLab'
describe('WASM owner form arguments',()=>{
  it('only accepts i32 and bounds counts',()=>{
    expect(parseWasmArgs('20,22','add')).toEqual([20,22]);expect(parseWasmArgs('-2147483648,2147483647','run')).toEqual([-2147483648,2147483647]);
    for(const input of ['--help','3.14','1e2','2147483648','-2147483649','1,','1,2,3,4,5,6,7,8,9','x'])expect(parseWasmArgs(input,'add')).toBeNull()
  })
  it('does not pass user arguments to _start',()=>{expect(parseWasmArgs('','_start')).toEqual([]);expect(parseWasmArgs('1','_start')).toBeNull()})
})
