import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseCliArgs } from '../args.ts';

void describe('parseCliArgs', () => {
  void it('defaults to tui when invoked with no arguments', () => {
    const parsed = parseCliArgs([]);
    assert.equal(parsed.command, 'tui');
    assert.deepEqual(parsed.positionals, []);
    assert.equal(parsed.json, false);
    assert.equal(parsed.force, false);
    assert.equal(parsed.discardUnsaved, false);
    assert.equal(parsed.restartApp, false);
    assert.equal(parsed.noColor, false);
    assert.equal(parsed.alias, undefined);
    assert.equal(parsed.lang, undefined);
  });

  void it('parses all subcommand aliases and boolean/value flags', () => {
    assert.equal(parseCliArgs(['ls']).command, 'list');
    assert.equal(parseCliArgs(['list']).command, 'list');
    assert.equal(parseCliArgs(['whoami']).command, 'current');
    assert.equal(parseCliArgs(['status']).command, 'current');
    assert.equal(parseCliArgs(['current']).command, 'current');
    assert.equal(parseCliArgs(['add']).command, 'add');
    assert.equal(parseCliArgs(['mv', 'a', 'b']).command, 'rename');
    assert.equal(parseCliArgs(['rm', 'a']).command, 'remove');
    assert.equal(parseCliArgs(['delete', 'a']).command, 'remove');
    assert.equal(parseCliArgs(['logout', '--discard-unsaved']).discardUnsaved, true);
    assert.equal(parseCliArgs(['doctor', '--no-color']).noColor, true);
    assert.equal(parseCliArgs(['-h']).command, 'help');
    assert.equal(parseCliArgs(['--help']).command, 'help');
    assert.equal(parseCliArgs(['-v']).command, 'version');
    assert.equal(parseCliArgs(['--version']).command, 'version');

    const switched = parseCliArgs(['switch', 'work', '-f', '--restart-app', '--json']);
    assert.equal(switched.command, 'use');
    assert.deepEqual(switched.positionals, ['work']);
    assert.equal(switched.force, true);
    assert.equal(switched.restartApp, true);
    assert.equal(switched.json, true);

    const savedShort = parseCliArgs(['save', '-a', 'personal']);
    assert.equal(savedShort.command, 'save');
    assert.equal(savedShort.alias, 'personal');

    const savedEq = parseCliArgs(['save', '--alias=work-pro']);
    assert.equal(savedEq.command, 'save');
    assert.equal(savedEq.alias, 'work-pro');
  });

  void it('parses "-" shortcut for switching back to previous account', () => {
    const bareDash = parseCliArgs(['-']);
    assert.equal(bareDash.command, 'use');
    assert.deepEqual(bareDash.positionals, ['-']);

    const useDash = parseCliArgs(['use', '-', '--restart-app']);
    assert.equal(useDash.command, 'use');
    assert.deepEqual(useDash.positionals, ['-']);
    assert.equal(useDash.restartApp, true);
  });

  void it('parses --lang / -l flags with case-insensitive en/zh normalization', () => {
    assert.equal(parseCliArgs([]).lang, undefined);
    assert.equal(parseCliArgs(['--lang', 'zh']).lang, 'zh');
    assert.equal(parseCliArgs(['-l', 'zh-CN']).lang, 'zh');
    assert.equal(parseCliArgs(['--lang=zh_CN']).lang, 'zh');
    assert.equal(parseCliArgs(['--lang=EN']).lang, 'en');
    assert.equal(parseCliArgs(['--lang', 'en-US', 'list']).command, 'list');
    assert.equal(parseCliArgs(['--lang', 'en-US', 'list']).lang, 'en');
  });

  void it('stops flag parsing after "--"', () => {
    const parsed = parseCliArgs(['rename', '--', 'work', '-weird']);
    assert.equal(parsed.command, 'rename');
    assert.deepEqual(parsed.positionals, ['work', '-weird']);
  });

  void it('rejects invalid aliases, misplaced flags and inherited object keys', () => {
    for (const args of [
      ['add', 'bad alias'],
      ['add', '-a', 'bad alias'],
      ['use', 'a', 'b'],
      ['logout', '--alias', 'work'],
      ['save', '-a', 'a', '-a', 'b'],
      ['remove', 'work', '--discard-unsaved'],
      ['logout', '--restart-app'],
      ['constructor'],
      ['__proto__'],
    ]) {
      assert.throws(() => parseCliArgs(args), Error, args.join(' '));
    }
  });

  void it('accepts explicit quota requests only where they apply', () => {
    assert.equal(parseCliArgs(['quota']).command, 'quota');
    assert.equal(parseCliArgs(['usage', '--json']).command, 'quota');
    assert.equal(parseCliArgs(['current', '--quota']).quota, true);
    assert.equal(parseCliArgs(['use', 'work', '--quota']).quota, true);
    assert.equal(parseCliArgs(['list']).quota, false);
    assert.throws(() => parseCliArgs(['list', '--quota']), /--quota requires current or use/);
  });

  void it('rejects missing values, unsupported languages, and unknown flags/commands', () => {
    assert.throws(() => parseCliArgs(['--lang']), /requires a value/);
    assert.throws(() => parseCliArgs(['--lang=']), /requires a non-empty value/);
    assert.throws(() => parseCliArgs(['--lang', 'fr']), /Unsupported language/);
    assert.throws(() => parseCliArgs(['--lang', 'zh-foo']), /Unsupported language/);
    assert.throws(() => parseCliArgs(['--nonexistent']), /Unknown flag.*gpt-switch --help/);
    assert.throws(() => parseCliArgs(['unknown-cmd']), /Unknown command.*gpt-switch --help/);
    assert.throws(() => parseCliArgs(['save', '--alias']), /requires a value/);
    assert.throws(() => parseCliArgs(['save', '--alias=']), /requires a non-empty value/);
  });
});
