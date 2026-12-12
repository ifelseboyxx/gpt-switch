class GptSwitch < Formula
  desc "Switch Codex CLI accounts offline and check quota on demand"
  homepage "https://github.com/ifelseboyxx/gpt-switch"
  url "https://github.com/ifelseboyxx/gpt-switch/releases/download/v0.2.1/gpt-switch.mjs",
      using: :nounzip
  sha256 "beb947519e26086ef4f12dec80950fdb5265c8f08d3e87926b28836703650544"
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
