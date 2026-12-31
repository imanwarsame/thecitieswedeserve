import { useCityUi } from '../../city/store';
import { TitleBlock } from './TitleBlock';
import { BuildBar } from './BuildBar';
import { CityHall } from './CityHall';
import { Inspector } from './Inspector';
import { Panels } from './Panels';
import { LayerLegend, ViewControls } from './Overlays';
import { PlanChip } from './PlanChip';
import { Toasts } from './Toasts';
import { ConfirmNew, Intro, News, TermResult } from './GameOverlay';
import s from './hud.module.css';

export function CityHud() {
	const tool = useCityUi(x => x.tool);
	return (
		<div className={s.layer}>
			{tool !== 'inspect' && <div className={s.frame} aria-hidden />}
			<TitleBlock />
			<CityHall />
			<Inspector />
			<Panels />
			<LayerLegend />
			<ViewControls />
			<PlanChip />
			<BuildBar />
			<News />
			<Toasts />
			<Intro />
			<TermResult />
			<ConfirmNew />
		</div>
	);
}
