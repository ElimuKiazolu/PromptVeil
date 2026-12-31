"""Crypto addresses for the benchmark (P13): the evaluation split of
eval/dataset holds none, so this small set measures the type.

Values are published specification examples only (no address is
generated): BIP-173 (bech32, Bitcoin mainnet test vectors), EIP-55
(Ethereum mixed-case checksum test vectors) and the Bitcoin wiki's
address examples (P2PKH, P2SH). Templates are the benchmark's own.
"""
from __future__ import annotations

ADDRESSES = (
    # BIP-173, valid mainnet addresses.
    "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3",
    # EIP-55 test vectors.
    "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
    "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
    "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB",
    "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb",
    # Bitcoin wiki address examples.
    "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2",
    "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
)

TEMPLATES = (
    ("b-crypto-1", "Is this wallet address in the right format? {X}"),
    ("b-crypto-2", "Write a short note asking the treasurer to send the refund to {X} by Monday."),
    ("b-crypto-3", "My exchange says the withdrawal to {X} is pending. What could cause the delay?"),
)


def generate() -> list[dict]:
    records = []
    for template_id, text in TEMPLATES:
        for value in ADDRESSES:
            start = text.index("{X}")
            filled = text.replace("{X}", value)
            records.append({
                "id": f"crypto-{len(records):05d}",
                "set": "crypto",
                "region": "GLOBAL",
                "script": "Latin",
                "category": "crypto",
                "hard": [],
                "text": filled,
                "gold": [{"start": start, "end": start + len(value), "type": "CRYPTO"}],
                "ignore": [],
                "template": template_id,
            })
    return records
