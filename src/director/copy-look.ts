// The two last questions about an old copy, asked inside Linux or Ubuntu in one quiet program there:
// does a link from elsewhere lead into it or through it, and does a program use it. Only a clear
// "free" counts. What could not be read, a look that took too long, a missing tool: all are a doubt.
import { posix } from 'node:path'
import { runProcess } from '@director/process-host'
import { quotePosixShell as q } from '../shared/shell/launch/shell-argument-quoting'

const LOOK_MS = 120_000

// Links are followed one step at a time: one that leads through the copy to somewhere else counts.
// In installed packages only the packages themselves are looked at, not what is inside each; of
// those kept in a store (.pnpm, .bun) also the ones each stands beside. Of .git only the hooks.
const LOOK = String.raw`
use strict;
my ($folder, @roots) = map { pack 'H*', $_ } @ARGV;
my $find;
# It ends its own search too: one that hangs on a disk would go on without it.
sub answer { kill 'KILL', $find if $find; print "@_\n"; exit }
$SIG{ALRM} = sub { answer('its links could not be read in time') };
alarm 100;
my $real;
sub follow {
  my ($path) = @_;
  my ($at, $steps, @todo) = ('', 0, split m{/}, $path);
  while (@todo) {
    my $part = shift @todo;
    next if $part eq '' || $part eq '.';
    if ($part eq '..') { $at =~ s{/[^/]*\z}{}; next }
    my $next = "$at/$part";
    return if defined $real && $next eq $real;
    if (!lstat $next) {
      return "$next/" if $!{ENOENT} || $!{ENOTDIR};
      answer("$next could not be read");
    }
    if (-l _) {
      return "$next/" if ++$steps > 40;
      my $to = readlink $next;
      answer("$next could not be read") if !defined $to;
      $at = '' if $to =~ m{^/};
      unshift @todo, split m{/}, $to;
      next;
    }
    $at = $next;
  }
  return $at;
}
answer('its folder is a link or is gone') if -l $folder || !-d $folder;
my $own = follow($folder);
$real = $own;
my %tree;
for my $root (@roots) {
  my $at = follow($root);
  $tree{$at} = 1 if defined $at && -d $at;
}
my @trees = grep { my $t = $_; !grep { $_ ne $t && index($t, "$_/") == 0 } keys %tree } keys %tree;
if (@trees) {
  open STDERR, '>', '/dev/null';
  my @git = ('-type', 'd', '-path', '*/.git/*', '!', '-path', '*/.git/hooks', '!', '-path', '*/.git/hooks/*');
  my $kept = '*/node_modules/.*/*/node_modules';
  my @inner = ('-path', '*/node_modules/*/*/*', '!', '-path', $kept, '!', '-path', "$kept/*");
  for my $tree (@trees) {
    # From inside it: the names above it are not part of what is asked.
    chdir $tree or answer('the folders beside it could not be read in full');
    $find = open my $links, '-|', 'find', '.', '-ignore_readdir_race', @git, '-prune', '-o',
      '-path', "$kept/*/*/*", '-prune', '-o', @inner, '-prune', '-o', '-type', 'l', '-print0'
      or answer('its links could not be read');
    local $/ = "\0";
    while (my $link = <$links>) {
      chomp $link;
      $link = $tree . substr $link, 1;
      next if index($link, "$real/") == 0;
      answer("$link leads into it") if !defined follow($link);
    }
    my $whole = close $links;
    undef $find;
    $whole or answer('the folders beside it could not be read in full');
  }
}
my $name = qr{(?:\Q$real\E|\Q$folder\E)(?![\w-])};
my $read = sub { open my $f, '<', $_[0] or return ''; local $/; my $text = <$f>; defined $text ? $text : '' };
my @mounts = map { [map { s/\\(\d{3})/chr oct $1/ger } (split / /)[2, 3, 4]] }
  split /\n/, $read->('/proc/self/mountinfo') || answer('mounts could not be read');
my $under = sub { my ($path, $top) = @_; $top eq '/' || $path eq $top || index($path, "$top/") == 0 };
# The disk it is on, and its place there: under that place it can be mounted somewhere else too.
my ($disk) = sort { length $b->[2] <=> length $a->[2] } grep { $under->($real, $_->[2]) } reverse @mounts;
$disk or answer('mounts could not be read');
my $place = ($disk->[1] eq '/' ? '' : $disk->[1]) . ($disk->[2] eq '/' ? $real : substr $real, length $disk->[2]);
for (@mounts) {
  my ($number, $from, $to) = @$_;
  answer('something is mounted in it') if $from =~ /^$name/ || $to =~ /^$name/;
  answer("it is mounted at $to too") if $number eq $disk->[0] && $under->($from, $place) && $_ != $disk;
}
# A hidden part of a program that is itself seen, as every browser has: same name, up to the seen one.
sub part_of_a_seen_one {
  my ($state, $what) = @_;
  while ($state =~ /^PPid:\s+([1-9]\d*)$/m) {
    my $up = $1;
    $state = $read->("/proc/$up/status");
    return if $state !~ /^Name:\s+\Q$what\E$/m;
    return 1 if defined readlink "/proc/$up/cwd";
  }
  return;
}
opendir my $all, '/proc' or answer('programs could not be read');
for my $pid (grep { /^\d+$/ && $_ != $$ } readdir $all) {
  my $at = "/proc/$pid";
  my $cwd = readlink "$at/cwd";
  my @seen = ($cwd, readlink "$at/exe", map { $read->("$at/$_") } qw(cmdline environ maps));
  if (opendir my $open, "$at/fd") { push @seen, map { readlink "$at/fd/$_" } readdir $open }
  my $state = $read->("$at/status");
  my ($what) = $state =~ /^Name:\s+(.*)$/m;
  answer("the program $what uses it") if grep { defined $_ && $_ =~ $name } @seen;
  next if defined $cwd || $state !~ /^Uid:\s+$<\s/m || $state =~ /^State:\s+Z/m;
  # Services of the login, which hide from everyone and stand in no project.
  next if $what =~ /^(?:systemd|\(sd-pam\)|ssh-agent|gpg-agent|gnome-keyring-d)$/;
  next if part_of_a_seen_one($state, $what);
  answer("the program $what does not show where it works");
}
print "free\n";
`

/**
 * `trees`: the project folder and its other work copies. The folder of all copies is looked at too.
 * Without them only programs are looked at.
 */
export function lookCommand(folder: string, trees?: string[]) {
  const hex = (text: string) => Buffer.from(text).toString('hex')
  const roots = trees ? [...trees.filter((tree) => tree !== folder), posix.dirname(folder)] : []
  // As numbers: this program is one of those it looks at, and must not find itself.
  return [
    'command -v ionice >/dev/null && ionice -c 3 -p $$ >/dev/null 2>&1',
    `LC_ALL=C exec nice -n 19 perl -e ${q(LOOK)} -- ${[folder, ...roots].map(hex).join(' ')}`
  ].join('\n')
}

/** Programs and links can be seen in full only inside Linux, or in Ubuntu from Windows. */
export const canLook = (folder: string, platform = process.platform) =>
  /^\/(?!\/)/.test(folder) && (platform === 'linux' || platform === 'win32')

/** Why the copy has to stay, or undefined when nothing leads into it and nothing uses it. */
export async function inTheWay(folder: string, trees?: string[]): Promise<string | undefined> {
  // Never a long look over a Windows disk from inside Ubuntu.
  if (trees?.some((tree) => /^\/mnt\/[a-z](?:\/|$)/.test(tree))) {
    return 'a work copy of its project is on a Windows disk, which is not looked through'
  }
  const command = lookCommand(folder, trees)
  const { guestRunner } = await import('./ubuntu-calls')
  const r = await (
    process.platform === 'win32'
      ? guestRunner('Ubuntu').run(command, { timeoutMs: LOOK_MS })
      : runProcess({ program: '/bin/sh', args: ['-c', command], timeoutMs: LOOK_MS })
  ).catch(() => undefined)
  const said = r && r.code === 0 && !r.timedOut ? r.stdout.trim() : ''
  return said === 'free' ? undefined : said || 'its links and programs could not be read'
}
