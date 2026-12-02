import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../src/guard/breaker.ts';

const LIMITS = { repeatWarn: 3, repeatStop: 5, failuresInRow: 4, maxToolCalls: 30 };

describe('CircuitBreaker', () => {
  it('lets different calls through', () => {
    const b = new CircuitBreaker(LIMITS);
    for (let i = 0; i < 20; i++) expect(b.toolRequest('Read', { file_path: `f${i}.ts` }).action).toBe('ok');
  });

  it('refuses a call repeated in a row, then stops the task if it keeps going', () => {
    const b = new CircuitBreaker(LIMITS);
    const call = () => b.toolRequest('Bash', { command: 'npm test', timeout: 1 });
    expect(call().action).toBe('ok');
    expect(call().action).toBe('ok');
    const warn = call();
    expect(warn.action).toBe('warn');
    expect(warn.action === 'warn' && warn.reason).toMatch(/same Bash call/);
    expect(call().action).toBe('warn');
    const stop = call();
    expect(stop.action).toBe('stop');
    expect(b.trippedReason).toMatch(/going round in circles/);
    // Once stopped, everything else is refused too.
    expect(b.toolRequest('Read', { file_path: 'x' }).action).toBe('stop');
  });

  it('sees the same input with its keys in another order as the same call', () => {
    const b = new CircuitBreaker(LIMITS);
    b.toolRequest('Edit', { a: 1, b: 2 });
    b.toolRequest('Edit', { b: 2, a: 1 });
    expect(b.toolRequest('Edit', { a: 1, b: 2 }).action).toBe('warn');
  });

  it('catches a loop that is not in a row (A, B, A, B …)', () => {
    const b = new CircuitBreaker(LIMITS);
    const verdicts = [];
    for (let i = 0; i < 14; i++)
      verdicts.push(b.toolRequest('Bash', { command: i % 2 ? 'ls' : 'npm test' }).action);
    expect(verdicts).toContain('stop');
    expect(verdicts).not.toContain('warn');
  });

  it('stops on failures in a row; a success resets the count', () => {
    const b = new CircuitBreaker(LIMITS);
    for (let i = 0; i < 3; i++) expect(b.toolResult(true).action).toBe('ok');
    expect(b.toolResult(false).action).toBe('ok');
    for (let i = 0; i < 3; i++) expect(b.toolResult(true).action).toBe('ok');
    const stop = b.toolResult(true);
    expect(stop.action === 'stop' && stop.reason).toMatch(/4 tool calls in a row failed/);
  });

  it('stops a runaway task, and starts over for the next task', () => {
    const b = new CircuitBreaker(LIMITS);
    for (let i = 0; i < 30; i++) b.toolRequest('Read', { file_path: `f${i}` });
    expect(b.toolRequest('Read', { file_path: 'one more' }).action).toBe('stop');
    b.reset();
    expect(b.trippedReason).toBeNull();
    expect(b.toolRequest('Read', { file_path: 'f0' }).action).toBe('ok');
  });
});
