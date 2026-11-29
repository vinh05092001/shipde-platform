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
