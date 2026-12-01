// Stand-in CLI for adapter contract tests. Behaviour comes from FAKE_CLI_MODE.
const mode = process.env.FAKE_CLI_MODE;
// A real CLI would reject or misread a literal placeholder; fail loudly instead.
if (process.argv.some((a) => /\{(model|effort)\}/.test(a))) process.exit(19);
const after = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
if (process.argv.includes('--version')) {
  if (mode === 'no-version') {
    console.log('usage: fake-cli [options]');
    process.exit(0);
  }
  console.log('fake-cli 1.2.3');
  process.exit(0);
}
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  if (mode === 'codex-jsonl' || mode === 'codex-jsonl-overflow') {
    const lines = mode === 'codex-jsonl-overflow' ? 2100 : 90;
    for (let i = 0; i < lines; i += 1)
      console.log(JSON.stringify({ type: 'item.completed', item: { text: 'x'.repeat(1024) } }));
    console.log(
      JSON.stringify({
        type: 'turn.completed',
        usage: {
          input_tokens: 100,
          cached_input_tokens: 90,
          output_tokens: 3,
        },
      })
    );
    return;
  }
  if (mode === 'echo-home') {
    // Reports which Codex home the check really used.
    const home = process.env.CODEX_HOME ? process.env.CODEX_HOME.split(/[\\/]/).pop() : 'none';
    console.log(
      JSON.stringify({
        usage: { input_tokens: 1, output_tokens: 1 },
        model: 'home-' + home,
      })
    );
    return;
  }
  if (mode === 'no-usage') {
    console.log('ok');
    return;
  }
  console.log(
    JSON.stringify({
      result: input.includes('ok') ? 'ok' : '?',
      usage: { input_tokens: 5, output_tokens: 1 },
      model: after('--model') ?? after('-m') ?? 'fake-model-2',
    })
  );
});
