class GptSwitch < Formula
  desc "Switch Codex CLI accounts offline and check quota on demand"
  homepage "https://github.com/ifelseboyxx/gpt-switch"
  url "https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.5.0/gpt-switch.mjs",
      using: :nounzip
  sha256 "4d0c7f8077f3e4becef010900cac64f0dbf3feafa3869985231d74db977723b5"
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
