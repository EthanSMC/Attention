#!/bin/bash
set -eu
cd "$(dirname "$0")"
if test -s "$HOME/.config/attention/deepseek.env"; then
  printf '%s\n' 'Attention 的本机密钥已保存，没有覆盖。'
  exit 0
fi
exec ./AttentionKey
