# 研迹ResearchTrace

面向文献检索、论文精读、批注和证据分析的本地科研工作台。

从关键词到原文，每个结论都有出处。

## 当前功能

- 首页，汇总项目与文献统计、最近文献、待对比文献、最近报告和任务记录，提供阅读入口及 Word / JSON 下载。
- 文献发现，OpenAlex 主源、Crossref 备用。普通关键词检索不调用生成模型；「中文搜英文（AI，计费）」将中文需求整理为英文检索词后查询真实题录，并展示本次实际使用的检索词。
- 我的资源库，科研项目、PDF 导入、分页文本、手动批注和笔记。
- 论文精读，阅读卡片、AI 批注和论文问答，共用华龙模型配置。
- 多文献分析，对比方法、指标及结果，保留来源摘录；逐字匹配不等于语义已经核验，使用者仍需对照原文。
- 文献分析页也可下载当前报告。Word 使用报告中已有的题录和证据快照生成，包含原文摘录、页码、段落、文件版本与可比性说明，导出过程不调用模型。
- 划词操作，在提取正文的同一段内选中文字，用快捷键或按钮搜论文、查本篇、解释或建立批注。

科研绘图、组会助手、模拟导师目前不在导航中。模块代码和历史资料保留，不会因本次模型切换被删除。

## 启动

推荐 Python 3.12。

```powershell
python -m pip install -r requirements.txt
python -m streamlit run app.py
```

Windows 也可使用 `launch.bat`。默认打开 `http://localhost:8501/`。

## 魔搭创空间部署

使用 Streamlit SDK，入口为 `app.py`，Python 3.12。Docker SDK 可使用根目录的 `Dockerfile` 与 `start.sh`，监听 `0.0.0.0:7860`。

云端启动后先验证访问口令，通过验证才加载科研资料和模型配置。请在创空间设置的环境变量中配置以下项目，保存后重启空间。

| 环境变量 | 用途 |
| --- | --- |
| `RESEARCHFLOW_ACCESS_PASSWORD` | 必填。演示访问口令，保存在平台私密环境变量中 |
| `HUALONG_API_KEY` | 华龙 API Key，保存在平台私密环境变量中。缺少时仍可使用本地阅读和普通检索 |
| `HUALONG_ENDPOINT` | 默认为 `https://api.hualong-ai.com/v1` |
| `HUALONG_MODEL_ID` | 默认为 `gpt-6.3-astra` |
| `RESEARCHFLOW_DATA_DIR` | 云端默认为 `/mnt/workspace/researchtrace`，SQLite 和上传文件由此目录派生 |

通过访问口令的访客共用演示库、笔记与模型额度。不要上传敏感资料。初始化不会调用模型，也不会自动把本机资料或加密密钥迁移到云端。密钥及访问口令不应放入源码或普通配置文件。

魔搭持久化卷在重启后保留，转移或重命名创空间仍可能造成数据丢失，重要资料需另行备份。

打包命令如下，输出位于 `output/` 内的独立目录，包含待上传文件夹与 ZIP。只收集运行源码、主题、品牌图标和启动配置，排除用户数据、凭证、测试与 Git 历史。

```powershell
python scripts/package_modelscope.py
```

## 华龙 AI 接入

当前使用本机预配置的华龙 AI，模型为 `gpt-6.3-astra`。基础地址 `https://api.hualong-ai.com/v1` 按 Chat Completions 协议补全聊天端点。应用启动自动读取本机加密记录，界面没有模型参数、密钥表单或系统设置入口。

密钥通过当前 Windows 账户的 DPAPI 加密保存在项目目录之外，不写入源码、论文数据库或浏览器存储。本机回环访问才能加载，其他设备或其他 Windows 账户不会共享该密钥。更换电脑时需要单独配置。

文献、批注、笔记和分析报告保存在 `data/`。AI 功能按华龙账户规则计费，普通文献搜索和本地阅读不调用生成模型。切换后新请求不再计入 TokenPay 专项归因。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| Ctrl+Shift+F | 将选中文字发送至学术数据源搜索论文 |
| Ctrl+Shift+L | 本地检索当前论文 |
| Ctrl+Shift+E | 发起选区解释，确认后才调用华龙并计费 |
| Ctrl+Shift+N | 打开选区批注表单 |

PDF 页面本身仍为图像，快捷操作在提取正文区域生效。操作系统或浏览器拦截组合键时可使用页面按钮。

## 测试

```powershell
python -m unittest discover -s tests -v
```

测试使用模拟模型响应和临时数据库，不需要真实密钥，不请求付费模型。

## 目录

- `app.py`，主题、路由和导航。
- `researchflow/hualong.py`，请求地址校验、Chat Completions 传输和脱敏错误。
- `researchflow/model_interface.py`，统一科研模型调用。
- `researchflow/local_auth.py`，可选本机加密记忆。
- `researchflow/features/`，四个当前导航页和论文阅读器。
- `researchflow/db.py`、`literature.py`、`evidence.py`，本地持久化、学术检索和证据检查。
- `tests/`，离线回归验证。
