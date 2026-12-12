class GptSwitch < Formula
  desc "Zero-network, OS-keyring-backed multi-account switcher for OpenAI Codex CLI"
  homepage "https://github.com/ifelseboyxx/gpt-switch"
  url "https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.1.0/gpt-switch.mjs",
      using: :nounzip
  sha256 "e8e045ec3e6658b288740790aae766a0510b912d724f8a929cfc924a8c4ca3f1"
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
