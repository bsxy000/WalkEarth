# 路线服务

在项目根目录运行。Docker Compose 只用于启动本地 PostGIS，数据库端口仅监听本机。以下是 PowerShell 命令。

```powershell
docker compose -f backend/compose.yaml up -d --wait
python -m venv backend/.venv
backend/.venv/Scripts/python.exe -m pip install -r backend/requirements.txt
backend/.venv/Scripts/python.exe -m backend.import_catalog --all-afcd --publish-pilot-photos
backend/.venv/Scripts/python.exe -m uvicorn backend.app:app --host 127.0.0.1 --port 8011
```

打开 [大潭郊遊徑预览](http://127.0.0.1:8011/#/route/hk-cty_1) 或 [OpenAPI 文档](http://127.0.0.1:8011/docs)。
若旧预览地址使用 8000 端口，可以先结束项目的 `python -m http.server`，再把上面的 Uvicorn 端口改为 8000。
详情 Banner 需要路线 API 和运行中的数据库，纯静态预览只显示现有路线内容。
导入器默认只处理大潭郊遊徑；加 `--all-afcd` 导入仓库中的全部 AFCD 公开路线。照片发布需显式加 `--publish-pilot-photos`，
使用固定的 Commons 文件清单；若环境无法访问 Wikimedia，可以下载清单中的原件，传入 `--photos-dir <图片目录>`。
变体和私有原件位于被 Git 忽略的 `backend/.data/`。迁移和导入可以重复运行。详情页使用 API 并提供现有静态路线回退，
发现列表和地图工作台的公共目录仍使用现有静态数据；AFCD 完整航点按需从静态 GPX 或本 API 加载。

## 部署到 Debian + Cloudflare

兰州路线使用现有的模拟轨迹和三张已标注来源的实景照片。可以从仓库生成导入数据：

```sh
node tools/export-lanzhou-demo.cjs launch-seed.json
python -m backend.import_lanzhou launch-seed.json
```

Debian 源站可使用 `tools/provision-walkearth-api.sh` 初始化独立数据库、导入兰州和 AFCD 路线并启动 `walkearth-api.service`。脚本需要 PostgreSQL、PostGIS 和 Python venv。请在包含 `backend/`、`assets/`、`dist/`、`tools/` 和 `launch-seed.json` 的发布目录运行。API 服务使用本机 Unix socket 和只读数据库角色。照片和下载暂存于 `/var/lib/walkearth-api`，Nginx 按示例转发 `/api/` 和 `/route-files/`。公网接口验证通过后再发布前端。

1. 用 Python 虚拟环境运行 Uvicorn，常驻进程绑定 `127.0.0.1:8011`，由 Nginx 同域转发 `/api/`。继续使用站点现有的回源端口配置。
2. 配置 `DATABASE_URL` 连接启用了 PostGIS 的数据库。迁移使用有建表权限的账户。正式 API 使用只读数据库角色，导入器使用单独的写入角色。
3. 导入进程设置 `R2_ENDPOINT_URL`、`R2_PUBLIC_BUCKET`、`R2_PRIVATE_BUCKET`、`AWS_ACCESS_KEY_ID` 和 `AWS_SECRET_ACCESS_KEY`。
   API 和导入进程使用一致的 `PUBLIC_OBJECT_BASE_URL`，例如 `https://media.example.com`。公开桶绑定对应自定义域名；
   为站点源配置 R2 CORS，允许浏览器跨域 GET 完整 GeoJSON。私有桶不绑定公开域名。
4. 在独立环境导入并检查路线、两张 Banner、署名和三个下载格式，再启用新版前端。保留上一版前端产物可回滚。

当前使用命令行发布试点及批量实景图库。通用的后台搜图任务、管理员审核接口和用户私有文件签名下载属于后续阶段。

## 批量更新目的地图库

`backend/scenery_sources.json` 是经筛选的 Commons 文件清单。运行 `python -m backend.sync_scenery`
会核对文件页的作者与许可，生成 `assets/scenery` 的 WebP 与图库索引；需要 `dist/` 时再运行 `python tools/publish-static.py` 同步。
原图下载缓存保存在本地数据目录。新目的地至少需要一张许可明确的照片。

官方路线导入后，可运行 `python -m backend.publish_scenery` 为现有 AFCD 路线发布图库关系。
未核实具体拍摄路段的照片标注为目的地参考景观。路线详情优先使用 API 返回的照片，
静态发布版和行程故事可以使用随站点发布的同一套压缩图库。
