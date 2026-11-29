/**
 * 塔防游戏独立页面：以 iframe 加载 public/apps/tower-defense-game/ 下的静态游戏。
 * 游戏代码保持原样、不经过 Vite 打包；外层由 AppHost 提供统一的返回栏与更新提示。
 * iframe 的 src 相对本页（apps/tower-defense/index.html）解析为 apps/tower-defense-game/index.html。
 */
export default function TowerDefenseApp() {
  return (
    <div className="w-full h-full flex flex-col bg-[#0f1115]">
      <iframe
        title="塔防游戏"
        src="../tower-defense-game/index.html"
        className="flex-1 w-full border-0 bg-[#0f1115]"
      />
    </div>
  )
}
