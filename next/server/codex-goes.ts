/**
 * Whether a person's Codex can be used as it is set up, asked of Codex itself: `codex login status` knows OpenAI's sign-in alone, and
 * somebody may go by a provider of their own. What it answers of its settings has keys in it, as a provider's or those of a server of
 * tools: this reads it in the shell and says names alone, a line of JSON: `mcp`, the servers of tools there are, and `needs`, the
 * variable that the provider asks for where that is not set. It ends with 0, with 3 where a sign-in is missing, with 4 where that variable
 * is, and with 5 where Codex does not tell, or tells something that this cannot read to its end. Codex is ended with all that it began. By the `perl` that every Linux and Mac has.
 */
export const GOES = String.raw`$SIG{ALRM} = $SIG{TERM} = $SIG{HUP} = sub { exit 5 }; $SIG{PIPE} = "IGNORE"; delete $ENV{RUST_LOG}; alarm 8; my ($pid, $out);
# it is waited for last: until then its number is nobody else's
END { my $code = $?; if ($pid) { $SIG{$_} = "IGNORE" for qw(ALRM TERM HUP); kill "TERM", $pid, -$pid; for (1 .. 20) { vec(my $of = "", fileno $out, 1) = 1; last if select($of, undef, undef, 0.05) && !sysread $out, my $rest, 65536 } kill "KILL", $pid, -$pid; waitpid $pid, 0 } $? = $code }
pipe(my $from, my $in) && pipe($out, my $to) or exit 5; $pid = fork; exit 5 unless defined $pid;
unless ($pid) { setpgrp 0, 0; $SIG{PIPE} = "DEFAULT"; open STDIN, "<&", $from; open STDOUT, ">&", $to; exec "codex", "app-server"; exit 5 }
close $from; close $to; select($in); $| = 1; select(STDOUT);
# piece by piece: an older perl repeats nothing in one match more than 32766 times
sub text { /\G\s*"/gc or return; my $from = pos() - 1; 1 while /\G(?:[^"\\]{1,9999}|\\.)/gcs; /\G"/gc or exit 5; return substr $_, $from, pos() - $from }
sub value { my ($deep) = @_; exit 5 if $deep > 100;
  if (/\G\s*\{/gc) { my %all; return \%all if /\G\s*\}/gc; while (1) { my $name = text() // exit 5; /\G\s*:/gc or exit 5; $all{$name} = value($deep + 1); next if /\G\s*,/gc; /\G\s*\}/gc or exit 5; return \%all } }
  if (/\G\s*\[/gc) { my @all; return \@all if /\G\s*\]/gc; while (1) { push @all, value($deep + 1); next if /\G\s*,/gc; /\G\s*\]/gc or exit 5; return \@all } }
  return text() // do { /\G\s*(-?\d[\d.eE+-]*|true|false|null)/gc or exit 5; $1 };
}
sub within { my ($of, $name) = @_; my $is = $of->{"\"$name\""}; return {} if !defined $is || $is eq "null"; exit 5 unless ref $is eq "HASH"; return $is }
sub asks {
  my ($id, $rest) = @_; print $in "{\"id\":\"$id\",$rest}\n";
  while (defined($_ = <$out>)) { exit 5 if length > 20_000_000; my $said = value(0); /\G\s*\z/gc && ref $said eq "HASH" or exit 5; next unless ($said->{"\"id\""} // "") eq "\"$id\""; exit 5 unless ref $said->{"\"result\""} eq "HASH"; return $said->{"\"result\""} }
  exit 5;
}
asks("i", "\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"ovis\",\"title\":\"Ovis\",\"version\":\"1\"},\"capabilities\":{\"experimentalApi\":true}}"); print $in "{\"method\":\"initialized\"}\n";
my $config = asks("c", "\"method\":\"config/read\",\"params\":{\"includeLayers\":false}")->{"\"config\""}; exit 5 unless ref $config eq "HASH";
my $account = asks("a", "\"method\":\"account/read\",\"params\":{\"refreshToken\":false}"); my $by = $config->{"\"model_provider\""} // "null";
my $needs = $by eq "null" ? "null" : within(within($config, "model_providers"), substr($by, 1, -1))->{"\"env_key\""} // "null";
if ($needs eq "null") { undef $needs } else { $needs =~ /^"([A-Za-z_][A-Za-z0-9_]*)"\z/ or exit 5; $needs = $1; undef $needs if length($ENV{$needs} // "") }
print "{\"type\":\"ovis\",\"mcp\":[", join(",", keys %{within($config, "mcp_servers")}), "]", $needs ? ",\"needs\":\"$needs\"" : "", "}\n";
exit(($account->{"\"requiresOpenaiAuth\""} // "") eq "false" || ref $account->{"\"account\""} eq "HASH" ? $needs ? 4 : 0 : 3);
`;
