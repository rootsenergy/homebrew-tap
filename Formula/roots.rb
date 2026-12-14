# Homebrew formula of the Roots CLI starter. Generated; its checksum is the starter's in this repository.
class Roots < Formula
  desc "Starter of the Roots CLI: signs in with a Roots account and loads the CLI"
  homepage "https://roots.energy"
  url "https://raw.githubusercontent.com/rootsenergy/homebrew-tap/v0.3.0/starter/roots.mjs"
  version "0.3.0"
  sha256 "19cff688cd8286c6dd5c198f0dd035b37a60ae3e25695b058f043e9eeb914f0e"

  depends_on "cloudflared"
  depends_on "node"

  def install
    libexec.install "roots.mjs"
    (bin/"roots").write <<~SH
      #!/bin/sh
      exec "#{Formula["node"].opt_bin}/node" "#{libexec}/roots.mjs" "$@"
    SH
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/roots starter")
  end
end
