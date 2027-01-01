import { expectSubquadratic } from './growth.test-support'
import { expect, it } from 'vitest'
import { title } from './activity'
import { beforeSecret, masked } from './masked'

it.each([
  ['psql postgresql://anna:Wort1@host/db', 'psql postgresql://anna:…'],
  ['psql postgresql://anna:Wo@rt:1@host/db', 'psql postgresql://anna:…'],
  ['x https://me@mail.x:Wort1@host', 'x https://me@mail.x:…'],
  ['tool --password Wort1 run', 'tool --password …'],
  ['tool --db-password=Wort1 run', 'tool --db-password=…'],
  ['PGPASSWORD=Wort1 psql -h x', 'PGPASSWORD=…'],
  ['go && API_KEY="ab12" x', 'go && API_KEY=…'],
  ['curl -s -u anna:Wort1 https://x.y', 'curl -s -u anna:…'],
  ['curl --user="anna:Wo rt1" x', 'curl --user="anna:…'],
  ['curl -H "Authorization: Bearer ab.cd12"', 'curl -H "Authorization: …'],
  ['curl -H "X-Api-Key: Wort" x', 'curl -H "X-Api-Key: …'],
  ['sshpass -p Wort1 ssh host', 'sshpass -p …'],
  ['openssl enc -passin pass:Wort1', 'openssl enc -passin pass:…'],
  ['mysql -P3306 -uroot -pWort1 db', 'mysql -P3306 -uroot -p…'],
  [`send ${'a1'.repeat(20)} now`, 'send … now'],
  ['MY_VERY_LONG_SERVICE_DATABASE_PASSWORD=Wo!rt#1 go', '…'],
  ['DB_PASS=Wort1 node a.js', 'DB_PASS=…'],
  ['x && PASS="Wort1" go', 'x && PASS=…'],
  ['DB_PWD=Wort1 node a.js', 'DB_PWD=…'],
  ['MY_CREDENTIALS=Wort1 go', 'MY_CREDENTIALS=…'],
  ['tool --passcode=12 go', 'tool --passcode=…'],
  ['tool --db-pass Wort1 go', 'tool --db-pass …'],
  ['npm config set //r/:_auth=Wort1', 'npm config set //r/:_auth=…'],
  ['redis-cli -h x -a Wort1 get y', 'redis-cli -h x -a …'],
  ['DB_PWD=/Wort1 go', 'DB_PWD=…'],
  ['tool --db-pwd=$Wort1 go', 'tool --db-pwd=…'],
  ['pwd=/Wort1 go', 'pwd=…'],
  ['PWD=Wort1 go', 'PWD=…'],
  ['x "Server=x;Uid=sa;Pwd=/Wort1;"', 'x "Server=x;Uid=sa;Pwd=…'],
  ['Pwd=Wort1 go', 'Pwd=…'],
  ['tool --auth Wort1 go', 'tool --auth …'],
  ['tool --credentials Wort1 go', 'tool --credentials …'],
  ['tool --db_pass Wort1 go', 'tool --db_pass …'],
  ['tool --pwd Wort1 go', 'tool --pwd …'],
  ['curl -H "X-Auth: Wort" x', 'curl -H "X-Auth: …'],
  ['echo db_pass: Wort1', 'echo db_pass: …']
])('%s: hidden from the secret on, what comes before stays', (command, seen) => {
  expect(masked(command)).toBe(seen)
})
/** However it is quoted or glued, and whatever follows: no piece of either secret is left. */
const VALUES = [
  'Wort1x',
  '"Wort1x rest"',
  `'Wort1x rest'`,
  `$'Wort1x rest'`,
  String.raw`'Wort1x'\''rest'`,
  `Wort1x"rest 1"'rest 2'`,
  String.raw`Wort1x\ rest`,
  '"Wort1x',
  String.raw`\"Wort1x\" rest`,
  `Digest user="Wort1x", response="rest"`,
  'Wort1x;rest|rest&rest)rest'
]
const PLACES = [
  'tool --password @',
  'tool --token=@',
  'SECRET=@ tool',
  `curl -d '{"password":@}' x`,
  String.raw`curl -d "{\"token\": @}" x`,
  `curl -d '{"pass":@}' x`,
  `curl -d '{"db_pwd": @}' x`,
  `curl -d '{"pwd":@}' x`,
  String.raw`curl -d "{\"auth\": @}" x`,
  'DB_PASS=@ tool',
  'tool --auth @',
  'curl -H "Authorization: @"',
  'curl -u anna:@ x',
  'SECRET=mysql -p@ db',
  'TOKEN=$(curl -u anna:@ https://x.y)',
  `bash -c "tool --password one1" && tool --api-key @`,
  `ssh host 'cd x && DB_PASSWORD=@ go'`
]
it.each(PLACES.flatMap((p) => VALUES.map((v) => p.replace('@', () => v))))('%s', (command) => {
  expect(masked(command)).not.toMatch(/ort1x|rest|one1/)
})
it.each([
  'git commit -m "New password rules"',
  'Fix the token count and the secret page',
  'Repair the token: it ends too early',
  'tool --password --verbose',
  'mkdir -p a/b && ssh -p 2222 host',
  'open https://x.y:8080/a@b http://localhost:4873/@x/y',
  'docker run -u 1000:1000 app',
  'Read the basic rules and the bearer plan',
  'BYPASS=1 COMPASS=2 go',
  'git log --author=anna --auth-type=none',
  'PWD=/tmp OLDPWD=$HOME go && cd ~/pwd',
  'PWD="$HOME/x" go',
  'All tests pass: 12 of 12',
  'Repair the auth: it ends too early',
  'pre-auth: look at step2',
  'tool --pass-through x && tool --first-pass --verbose',
  'ls -a x && docker run -a stdout app'
])('%s: nothing is hidden', (command) => {
  expect(masked(command)).toBe(command)
})
/** No list of names: whatever holds one of these words, in any case and with anything around it. */
const WORDS = [
  'secret',
  'password',
  'passwd',
  'pwd',
  'token',
  'api_key',
  'access_key',
  'private_key'
]
const NAMES = [
  ...WORDS.flatMap((w) => [w, `my_${w}`, `${w}_v2`, `app_${w}_key`, `${w}s`, w.replace('_', '')]),
  'app_secret_key',
  'jwt_secret_key',
  'mysql_pwd',
  'password_hash',
  'aws_secret_access_key',
  'github_token_ro',
  'client-secret-key',
  'pgpassword',
  'stripe_api_key_live'
]
it.each([...new Set(NAMES)])('a name with a secret word in it: %s', (low) => {
  const camel = low.replace(/(?:^|[_-])([a-z])/g, (_, c) => c.toUpperCase())
  for (const name of [low, low.toUpperCase(), camel, low.replaceAll('_', '-')]) {
    for (const [text, seen] of [
      [`${name}=Wort1 go`, `${name}=…`],
      [`x && ${name}="Wort1 a" go`, `x && ${name}=…`],
      [`tool --${name} Wort1 go`, `tool --${name} …`],
      [`tool --${name}=Wort1 go`, `tool --${name}=…`],
      [`curl -d '{"${name}":"Wort1"}' x`, `curl -d '{"${name}":…`]
    ]) {
      expect(beforeSecret(text)).toBe(seen)
      expect(masked(text)).not.toContain('Wort1')
    }
  }
})
it.each([
  ['DATABASE_URL=postgresql://anna:Wort1@host/db go', 'DATABASE_URL=postgresql://anna:…'],
  ['DATABASE_URL="postgres://anna:Wo/rt1@host:5432/db" go', 'DATABASE_URL="postgres://anna:…'],
  ['REDIS_URL=redis://:Wort1@host:6379/0 go', 'REDIS_URL=redis://:…'],
  ['git clone https://anna:Wort1@x.y/z.git', 'git clone https://anna:…'],
  ['psql postgres://anna:1234/Wort1@host/db', 'psql postgres://anna:…'],
  ['x redis://:12/Wort1@host:6379/0', 'x redis://:…'],
  ...[
    'DB_PASS_PROD',
    'db_pass_v2',
    'AUTH_KEY',
    'X_AUTH_HEADER',
    'credentials_json',
    'SIGNING_KEY',
    'encryption-key',
    'MASTER_KEY',
    'SESSION_KEY',
    'GH_PAT'
  ].flatMap((name) => [
    [`x && ${name}=Wort1 go`, `x && ${name}=…`],
    [`tool --${name} Wort1 go`, `tool --${name} …`],
    [`tool --${name}=Wort1 go`, `tool --${name}=…`],
    [`curl -d '{"${name}": "Wort1"}' x`, `curl -d '{"${name}": …`]
  ]),
  ['curl -H "X-Auth-Key: Wort" x', 'curl -H "X-Auth-Key: …'],
  // Harmless ones with such a word go too: the rule knows no list of exceptions.
  ['run --max-tokens 4000 -v', 'run --max-tokens …'],
  ['tool --password-file /etc/pw -v', 'tool --password-file …'],
  ['x && OLDPWD=Wort1 go', 'x && OLDPWD=…']
])('an address with a password, and what else is hidden: %s', (text, seen) => {
  expect(masked(text)).toBe(seen)
})
it.each([
  'keyboard=us monkey=1 go',
  'tool --keyboard us --monkey 3 --sort-key name',
  'python tokenize.py --input a.txt',
  'python -m tokenizer a.txt',
  'KEY=a PRIMARY_KEY=id go',
  'cat secrets/readme.md docs/password.md',
  'grep -rn token src',
  'git log --author=anna --bypass=1',
  'AUTH_URL=http://x.y AUTH_PROVIDER=github go',
  'tool --auth-method browser --auth-mode=x',
  'tool --path a --pattern b --patch=c --compat 1',
  'PATH=/usr/bin COMPAT=1 go',
  'open http://x.y:8080/a@b',
  'pass_rate=0.97 pass_count=12 {"pass_rate": 1}',
  'cd /x && PWD=/tmp OLDPWD=/x go',
  'DATABASE_URL=postgresql:///db_test go',
  'curl http://localhost:4873/@scope/pkg',
  'used tokens: 12k of 200k'
])('ordinary words stay readable: %s', (text) => {
  expect(masked(text)).toBe(text)
})
it('a title written by the program itself is covered as well', () => {
  expect(title('Bash', { description: 'Log in with --password Wort1', command: 'x' })).toBe(
    'Log in with --password …'
  )
})
it('masking work grows less than quadratically', () => {
  const parts = [
    'a-',
    '//a:',
    '//a',
    'pwd',
    'PWD-',
    'apikey',
    ' --token-',
    'x-pwd',
    '"token"',
    'curl -u ',
    'mysql -',
    ' --secret -',
    'x.',
    'bearer ',
    '-token',
    'token: ',
    '//',
    '\\"'
  ]
  expectSubquadratic(
    3000,
    (size) => {
      const inputs = parts.map((part) => part.repeat(size))
      return () => {
        for (const input of inputs) masked(input)
      }
    },
    3.6
  )
})
