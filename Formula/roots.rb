# Homebrew formula of the Roots CLI starter. Generated; its checksum is the starter's in this repository.
class Roots < Formula
  desc "Starter of the Roots CLI: signs in with a Roots account and loads the CLI"
  homepage "https://roots.energy"
  url "https://raw.githubusercontent.com/rootsenergy/homebrew-tap/v0.2.0/starter/roots.mjs"
  version "0.2.0"
  sha256 "08561e42d281f3508c14eea9d56c8346bc40341a11dc0f5f1d0eb99b199b0e7c"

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
