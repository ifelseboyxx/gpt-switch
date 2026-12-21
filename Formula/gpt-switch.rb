class GptSwitch < Formula
  desc "Switch Codex CLI accounts offline and check quota on demand"
  homepage "https://github.com/ifelseboyxx/gpt-switch"
  url "https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.4.0/gpt-switch.mjs",
      using: :nounzip
  sha256 "24760d2b71bb49f284b10671f4a5f2c968ddc60481d4bd8cbb045e6a5bd2cbbf"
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
