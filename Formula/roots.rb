# Homebrew formula of the Roots CLI starter. Generated; its checksum is the starter's in this repository.
class Roots < Formula
  desc "Starter of the Roots CLI: signs in with a Roots account and loads the CLI"
  homepage "https://roots.energy"
  url "https://raw.githubusercontent.com/rootsenergy/homebrew-tap/v0.3.2/starter/roots.mjs"
  version "0.3.2"
  sha256 "53be4c1fbb77794704a32c5fb6d19e51bada580662861b960cce327a53322201"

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
