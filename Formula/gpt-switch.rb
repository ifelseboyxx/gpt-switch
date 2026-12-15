class GptSwitch < Formula
  desc "Switch Codex CLI accounts offline and check quota on demand"
  homepage "https://github.com/ifelseboyxx/gpt-switch"
  url "https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.3.0/gpt-switch.mjs",
      using: :nounzip
  sha256 "9346c993a331b88dcaf52f4f28f7f9223822da115b875a2549f0fd39e53e3ebe"
  license "MIT"

  depends_on "node"

  def install
    libexec.install "gpt-switch.mjs" => "cli.mjs"
    (bin/"gpt-switch").write <<~EOS
      #!/bin/sh
      exec "#{formula_opt_bin("node")}/node" "#{libexec}/cli.mjs" "$@"
    EOS
  end

  test do
    assert_match "gpt-switch #{version}", shell_output("#{bin}/gpt-switch --version")
  end
end
