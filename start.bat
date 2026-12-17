@echo off
chcp 65001 >nul
rem ============================================================
rem 米家插座控制 Web 服务 - Windows 启动脚本（v2）
rem 用法：双击本文件即可启动；停止请在窗口内按 Ctrl+C
rem 说明：工作区会生成 countdowns.json（服务端倒计时持久化，含设备 id 与操作历史），
rem       请勿删除；本服务只支持单实例，切勿重复启动多个窗口。
rem ============================================================
setlocal
cd /d "%~dp0"

rem === 改端口：只改下面这一行的数字即可（例如改成 9000）===
set PORT=8080

rem === 定位 Python：优先 PATH，其次 py launcher ===
set PY_CMD=
where python >nul 2>&1 && set PY_CMD=python
if not defined PY_CMD where py >nul 2>&1 && set PY_CMD=py -3
if not defined PY_CMD (
  echo.
  echo   [启动失败] 未找到 Python，请安装 Python 3.8+ 并加入 PATH
  echo.
  pause
  exit /b 1
)

echo.
echo   米家插座控制服务正在启动...
echo   监听端口：%PORT%
echo   本机访问：http://127.0.0.1:%PORT%/
echo   局域网访问：http://本机IP:%PORT%/   （本机IP 可用 ipconfig 查看）
echo   停止服务：在本窗口按 Ctrl+C
echo   使用 Python：%PY_CMD%
echo.

%PY_CMD% server.py --host 0.0.0.0 --port %PORT%

if errorlevel 1 (
  echo.
  echo   [启动失败] 请依次检查：
  echo     1. 是否已安装 Python 3.8+ 并加入 PATH
  echo     2. 端口 %PORT% 是否被其他程序占用（netstat -ano ^| findstr :%PORT%）
  echo     3. devices.json 是否合法（JSON 语法、token 为 32 位 hex）
  echo     4. 8080 端口是否已被另一个本服务占用（本服务单实例，勿多开）
)
endlocal
pause
