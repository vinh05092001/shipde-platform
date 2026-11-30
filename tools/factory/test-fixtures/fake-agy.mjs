// Stand-in for agy.exe in AGY worker tests. FAKE_AGY_MODE picks the behaviour.
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const mode = process.env.FAKE_AGY_MODE ?? 'ok';
  if (mode === 'hang') setInterval(() => {}, 1000);
  else if (mode === 'fail') process.exit(3);
  else
    console.log(
      JSON.stringify({ status: 'SUCCESS', echoed: input.length, usage: { total_tokens: 7 } })
    );
});
