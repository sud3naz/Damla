# Damla atomic basket testnet proof

Run: 2026-12-12T21:34:31.525Z

Destination: DMLA:GA2K5RQJQLDXYB2Y2VBFMW2GIDCN5X3R4CEE6YP7RGXR2TEJFOF7QRC3

Synthetic DMLA has no monetary value. The test uses the configured Circle test USDC issuer; neither token is mainnet money.

issuer: GA2K5RQJQLDXYB2Y2VBFMW2GIDCN5X3R4CEE6YP7RGXR2TEJFOF7QRC3
market maker: GCC35FNOPT5YWHJC4GNQ76GKCGZ5ZQ2PIXSXNCIPN3PQSGP3WLPOEYVJ
user: GA5QQ4RI466RHIGKBAZEUWCAEIEXNDUK72W2M4HUZLYQY6F2T6NJ2EH2
Maker trustlines: [c50daa17f51737e6635a0f80b6665ec08e37d6ca10791f8462c3f1fbfbd3ed17](https://stellar.expert/explorer/testnet/tx/c50daa17f51737e6635a0f80b6665ec08e37d6ca10791f8462c3f1fbfbd3ed17)
Issue synthetic test asset: [4e1464ba8d8845d2cc8b7cdda2893e97c68c294a6e1b217db89a61f391f0a806](https://stellar.expert/explorer/testnet/tx/4e1464ba8d8845d2cc8b7cdda2893e97c68c294a6e1b217db89a61f391f0a806)
Direct DMLA/USDC offer: [36d5da5b9a6b9ddd9de5997aeafd2ad2f736e175e8cc4ce11c4406229c9f440b](https://stellar.expert/explorer/testnet/tx/36d5da5b9a6b9ddd9de5997aeafd2ad2f736e175e8cc4ce11c4406229c9f440b)
User receives 100 test USDC: [685816161523d5264a5b265a70be1da0b1c60c6730a5f56e597e601095af97a5](https://stellar.expert/explorer/testnet/tx/685816161523d5264a5b265a70be1da0b1c60c6730a5f56e597e601095af97a5)
One setup signed by an ephemeral SDK key after browser verifier checks. This run uses a local scheduler and live Testnet, without a Freighter UI session.
Setup: https://stellar.expert/explorer/testnet/tx/0c5288492570112a51e261085bd2cad23b938d22087d9c95123e52e81875a020
Each window spends 2 test USDC split equally between XLM and DMLA.
Withdraw synthetic liquidity: [e704cecbf9aba3522ac70453fc861945ecabb86edd4efa345c7bf05be7e7781e](https://stellar.expert/explorer/testnet/tx/e704cecbf9aba3522ac70453fc861945ecabb86edd4efa345c7bf05be7e7781e)
Window 1 failed on the second leg (op_too_few_offers). All three user balances matched before and after.
Restore synthetic liquidity: [704996c24146a829ee2ec9ef9782a5563d64a651f88c617887df5bfefd6ed98d](https://stellar.expert/explorer/testnet/tx/704996c24146a829ee2ec9ef9782a5563d64a651f88c617887df5bfefd6ed98d)

Window 1 failed · no assets received · https://stellar.expert/explorer/testnet/tx/4b5f2fa6807fc591adf8256aa50069ec9d4d28d903ff57b1021122a32f6c684b

Window 2 success · 9.0472822 XLM + 2.0000000 DMLA · https://stellar.expert/explorer/testnet/tx/d64ece33319120148bb6681dc8411ea9469f7a153b86ccf87625f9ccc1c34552

Window 3 success · 9.0472822 XLM + 2.0000000 DMLA · https://stellar.expert/explorer/testnet/tx/f21f26c69e33bf0d3590528a16786165fd1e31617b2b14341dcaf618ff8ca06c

Window 4 success · 9.0472822 XLM + 2.0000000 DMLA · https://stellar.expert/explorer/testnet/tx/432f770db74f8a937d2f62a34ca7ed8cf62ee28b62003e565251d4336b98d89e

Cleanup confirmed, zero remaining pre-authorizations. https://stellar.expert/explorer/testnet/tx/9d93dbdadf150d769115d111a463f33bdb88c28654ff3e36c25d03692b349647

Portfolio snapshot (test assets only, no monetary value). Missing reverse quotes are null.

```json
{
  "user": "GA5QQ4RI466RHIGKBAZEUWCAEIEXNDUK72W2M4HUZLYQY6F2T6NJ2EH2",
  "network": "testnet",
  "assets": [
    {
      "asset": {
        "code": "XLM",
        "issuer": null
      },
      "cost": "3.0000000",
      "quantity": "27.1418466",
      "average": "0.1105304",
      "costPercent": 50,
      "value": "64.7450743",
      "asOf": 1797111597984,
      "profit": "61.7450743"
    },
    {
      "asset": {
        "code": "DMLA",
        "issuer": "GA2K5RQJQLDXYB2Y2VBFMW2GIDCN5X3R4CEE6YP7RGXR2TEJFOF7QRC3"
      },
      "cost": "3.0000000",
      "quantity": "6.0000000",
      "average": "0.5000000",
      "costPercent": 50,
      "value": null,
      "asOf": null,
      "profit": null
    }
  ],
  "cost": "6.0000000",
  "value": null,
  "profit": null
}
```
