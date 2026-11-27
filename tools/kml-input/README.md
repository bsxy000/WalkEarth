# KML 输入目录

把要导入的 `.kml` 或 `.kmz` 文件放在这里，然后从 `tools` 目录运行：

```powershell
python kml2routes.py
```

如需给路线填入名称、热度、城市、来源链接或署名，可在本目录放置 UTF-8 编码的 `heat.csv`。字段示例见 [tools/README.md](../README.md#第二步可选提供热度与元数据)。

仅导入你自己拥有或已获明确再发布授权的轨迹。转换在本地完成，不会访问来源网站。
