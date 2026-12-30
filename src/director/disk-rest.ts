// For tests with a turned clock: real reads of the disk take as long as the computer needs, so they
// are waited for, never given a set time. Ten seconds at most, then the test goes on and says what is wrong.
const real = setTimeout

export async function diskRests(least = 1) {
  await new Promise((done) => real(done, least))
  const end = performance.now() + 10_000
  while (
    process.getActiveResourcesInfo().some((r) => /^(FSReq|FileHandleCloseReq)/.test(r)) &&
    performance.now() < end
  ) {
    await new Promise((done) => real(done, 1))
  }
}
