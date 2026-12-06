import { useCityUi } from '../../city/store';
import { TitleBlock } from './TitleBlock';
import { ToolPalette } from './ToolPalette';
import { Inspector } from './Inspector';
import { Panels } from './Panels';
import { LayerLegend, ViewControls } from './Overlays';
import { PlanChip } from './PlanChip';
import { Toasts } from './Toasts';
import s from './hud.module.css';

export function CityHud() {
	const tool = useCityUi(x => x.tool);
	return (
		<div className={s.layer}>
			{tool !== 'inspect' && <div className={s.frame} aria-hidden />}
			<TitleBlock />
			<ToolPalette />
			<Inspector />
			<Panels />
			<LayerLegend />
			<ViewControls />
			<PlanChip />
			<Toasts />
		</div>
	);
}
