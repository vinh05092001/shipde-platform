// Stand-in for agy.exe in AGY worker tests. FAKE_AGY_MODE picks the behaviour.
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const mode = process.env.FAKE_AGY_MODE ?? 'ok';
  if (mode === 'hang') setInterval(() => {}, 1000);
  else if (mode === 'fail') process.exit(3);
  else
    console.log(
      JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', echoed: JSON.parse(input).message.content.length },
      })
    );
});
