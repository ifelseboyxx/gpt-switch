class GptSwitch < Formula
  desc "Switch Codex CLI accounts offline and check quota on demand"
  homepage "https://github.com/ifelseboyxx/gpt-switch"
  url "https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.2.0/gpt-switch.mjs",
      using: :nounzip
  sha256 "57737480b84710d15c9bd112b299dc0e0807be3b977f28674de1e27abe57020d"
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
