# free-node-app

Node 网页应用（无框架，依赖仅 `ws`）：

- `GET /` 返回 `ok`
- `GET /sub` 返回 base64 编码订阅（两条 VLESS 节点，中文备注）
- `WS /ws` VLESS over WebSocket（仅 TCP 命令）

监听 8080；若平台注入了不同的 `PORT`，同时监听该端口。

## 环境变量

| 变量 | 说明 |
|---|---|
| `UUID` | 必填，VLESS 用户 UUID。**不要写进公开仓库代码**，在平台环境变量里设置，两个服务用同一个 |
| `NODE_US_HOST` | 美国加利福尼亚服务的公开域名 |
| `NODE_SG_HOST` | 新加坡服务的公开域名 |
| `SUB_TOKEN` | 可选。设置后 `/sub` 需要 `?token=...`，防止订阅被陌生人扫到后盗用流量 |

## 部署顺序（任意允许跑代理的平台）

1. 先部署两个服务（美西、新加坡各一），各自生成公开域名，目标端口 8080
2. 把两个域名分别填进两个服务的 `NODE_US_HOST` / `NODE_SG_HOST`，并设置相同 `UUID`（建议再设 `SUB_TOKEN`）
3. 重启/重新部署后，访问任意一个服务的 `/sub` 即得到包含两条节点的订阅

## 本地运行

```bash
npm install
UUID=$(uuidgen) NODE_US_HOST=us.example.com NODE_SG_HOST=sg.example.com npm start
curl localhost:8080/        # ok
curl localhost:8080/sub | base64 -d
```
