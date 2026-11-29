// Stand-in CLI for adapter contract tests. Behaviour comes from FAKE_CLI_MODE.
const mode = process.env.FAKE_CLI_MODE;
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
  if (mode === 'no-usage') {
    console.log('ok');
    return;
  }
  console.log(
    JSON.stringify({
      result: input.includes('ok') ? 'ok' : '?',
      usage: { input_tokens: 5, output_tokens: 1 },
      model: 'fake-model-2',
    })
  );
});
