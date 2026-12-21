import { startDesktopCaptureHost } from '@renderer/services/desktop-capture'

// 隐藏采集窗口专用入口：无界面，只承接主进程下发的采集与帧差命令
startDesktopCaptureHost()
